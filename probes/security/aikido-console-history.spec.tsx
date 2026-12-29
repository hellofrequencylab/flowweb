// The checks for FW-C-269; run by probes/security/aikido-console-history.mjs (not on its own). Tier 0.
// hosted/auth.ts reads its settings when it loads, so each check loads a fresh copy under the hosted env.
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SUPA = 'https://supa.example';
const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (sub: string, email: string) =>
  `${b64({ alg: 'none' })}.${b64({ email, sub, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
const KEPT = 'fw.console.v1';

async function signedInWithHistory() {
  vi.resetModules();
  vi.stubEnv('VITE_FW_HOSTED', '1');
  vi.stubEnv('VITE_SUPABASE_URL', SUPA);
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon');
  const a = await import('../../packages/web/src/hosted/auth');
  const token = jwt('u1', 'me@example.com');
  history.replaceState(null, '', `/#access_token=${token}&refresh_token=r1&expires_in=3600`);
  expect(a.consumeRedirect().kind).toBe('signin');
  const m = await import('../../packages/web/src/console/console-model');
  m.saveTurns([{ at: 1, who: 'you', text: 'private question' }]);
  expect(sessionStorage.getItem(KEPT)).not.toBeNull();
  return { a, token };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('FW-C-269 the console conversation leaves with its login', () => {
  it('1. a sign-out in another tab clears it when this tab next renews', async () => {
    const { a } = await signedInWithHistory();
    localStorage.removeItem('fw.hosted.session');
    expect((await a.renewAfterRejection('stale')).kind).toBe('signed_out');
    expect(sessionStorage.getItem(KEPT)).toBeNull();
  });

  it('2. a session the server will not renew clears it', async () => {
    const { a, token } = await signedInWithHistory();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 400 })));
    expect((await a.renewAfterRejection(token)).kind).toBe('signed_out');
    expect(sessionStorage.getItem(KEPT)).toBeNull();
  });

  it('3. another login signing in on this tab clears it', async () => {
    const { a } = await signedInWithHistory();
    const other = jwt('u2', 'them@example.com');
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ access_token: other, refresh_token: 'r2', expires_in: 3600 }), {
            status: 200,
          }),
      ),
    );
    await a.signInWithPassword('them@example.com', 'a-password-here');
    expect(a.signedInUserId()).toBe('u2');
    expect(sessionStorage.getItem(KEPT)).toBeNull();
  });

  it('4. switching business re-renders the open console with that business\'s conversation', async () => {
    const { a } = await signedInWithHistory();
    const m = await import('../../packages/web/src/console/console-model');
    a.chooseAccount('acct-1');
    m.saveTurns([{ at: 2, who: 'you', text: 'first business question' }]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const { RouterProvider } = await import('../../packages/web/src/shell/router');
    const { Console } = await import('../../packages/web/src/console/Console');
    const view = render(
      <RouterProvider>
        <Console />
      </RouterProvider>,
    );
    fireEvent.click(view.getByLabelText('Open AI console'));
    expect(view.container.textContent).toContain('first business question');
    act(() => a.chooseAccount('acct-2'));
    expect(view.container.textContent).not.toContain('first business question');
    view.unmount();
  });

  it('5. signing out of a local (paired) browser clears it too', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_FW_HOSTED', '');
    sessionStorage.setItem(KEPT, JSON.stringify({ scope: 'local|', turns: [{ at: 1, who: 'you', text: 'x' }] }));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    const { api } = await import('../../packages/web/src/api/client');
    await api.signOut().catch(() => undefined);
    expect(sessionStorage.getItem(KEPT)).toBeNull();
  });
});
