// The checks for FW-C-247; run by probes/ui/sign-in-github.mjs (not on its own). Tier 0.
// hosted/auth.ts reads its settings when it loads, so each check loads a fresh copy under the env it needs.
// The sign-in card is rendered with the auth module stood in, so the button is checked without leaving.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const SUPA = 'https://supa.example';
const SITE = 'https://flowweb.example';

type Auth = {
  authMethods: { password: boolean; link: boolean; google: boolean };
  githubSignIn: boolean;
  githubUrl(): string;
  signInWithGitHub(): void;
  consumeRedirect(): { kind: 'signin' | 'recovery' | null; error: string | null };
};

async function load(extra: Record<string, string> = {}): Promise<Auth> {
  vi.resetModules();
  vi.stubEnv('VITE_FW_HOSTED', '1');
  vi.stubEnv('VITE_SUPABASE_URL', SUPA);
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key-for-tests');
  vi.stubEnv('VITE_FW_AUTH_GOOGLE', '');
  vi.stubEnv('VITE_FW_AUTH_GITHUB', '');
  for (const [k, v] of Object.entries(extra)) vi.stubEnv(k, v);
  return (await import('../../packages/web/src/hosted/auth')) as unknown as Auth;
}

afterEach(() => {
  cleanup();
  vi.doUnmock('../../packages/web/src/hosted/auth');
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
});

describe('GitHub sign-in (FW-C-247)', () => {
  it('is off unless VITE_FW_AUTH_GITHUB is on, and leaves the other ways in exactly as they were', async () => {
    let a = await load();
    expect(a.githubSignIn).toBe(false);
    a = await load({ VITE_FW_AUTH_GITHUB: '1' });
    expect(a.githubSignIn).toBe(true);
    expect(a.authMethods).toEqual({ password: true, link: true, google: false });
  });

  it('sends the person to Supabase with the github provider and back to this site', async () => {
    const a = await load({ VITE_FW_AUTH_GITHUB: '1' });
    const u = new URL(a.githubUrl());
    expect(`${u.origin}${u.pathname}`).toBe(`${SUPA}/auth/v1/authorize`);
    expect(u.searchParams.get('provider')).toBe('github');
    expect(u.searchParams.get('redirect_to')).toBe(`${SITE}/`);
  });

  it('says a cancelled GitHub sign-in in our own words, without naming Google', async () => {
    history.replaceState(null, '', '/#error=access_denied&error_description=Visit+evil.example');
    const a = await load({ VITE_FW_AUTH_GITHUB: '1' });
    const r = a.consumeRedirect();
    expect(r.kind).toBeNull();
    expect(r.error).toMatch(/cancelled/i);
    expect(r.error).not.toMatch(/google|evil/i);
  });

  it('shows "Continue with GitHub" only when it is on, and the button starts the GitHub sign-in', async () => {
    for (const github of [false, true]) {
      vi.resetModules();
      const go = vi.fn();
      vi.doMock('../../packages/web/src/hosted/auth', () => ({
        authMethods: { password: true, link: true, google: false },
        githubSignIn: github,
        signInWithGitHub: go,
        signInWithGoogle: vi.fn(),
        signInWithPassword: vi.fn(async () => undefined),
        signUp: vi.fn(async () => ({ needsConfirm: false })),
        sendLink: vi.fn(async () => undefined),
        sendPasswordReset: vi.fn(async () => undefined),
        setPassword: vi.fn(async () => undefined),
      }));
      const mod = (await import('../../packages/web/src/home/HomePage')) as Record<string, unknown>;
      const Page = (mod.HomePage ?? mod.default) as (p: Record<string, unknown>) => JSX.Element;
      render(<Page />);
      const btn = screen.queryByRole('button', { name: /continue with github/i });
      if (!github) {
        expect(btn).toBeNull();
      } else {
        expect(btn).not.toBeNull();
        fireEvent.click(btn as HTMLElement);
        await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
      }
      cleanup();
    }
  });
});
