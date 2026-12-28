// The checks for FW-C-258; run by probes/security/aikido-web-client.mjs (not on its own). Tier 0.
// hosted/auth.ts reads its settings when it loads, so each auth check loads a fresh copy under the hosted env.
import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SUPA = 'https://supa.example';
const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (sub: string, email: string) =>
  `${b64({ alg: 'none' })}.${b64({ email, sub, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;

async function auth() {
  vi.resetModules();
  vi.stubEnv('VITE_FW_HOSTED', '1');
  vi.stubEnv('VITE_SUPABASE_URL', SUPA);
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon');
  return await import('../../packages/web/src/hosted/auth');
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

describe('FW-C-258 web client', () => {
  it('1. a malformed escape in a flow path or an invite link matches nothing instead of throwing', async () => {
    const { match } = await import('../../packages/web/src/shell/router');
    const { inviteFromPath } = await import('../../packages/web/src/home/firstRun');
    const { flowOf } = await import('../../packages/web/src/console/console-model');
    expect(() => match('/runs/:id', '/runs/%E0%A4%A')).not.toThrow();
    expect(match('/runs/:id', '/runs/%E0%A4%A')).toBeNull();
    expect(match('/runs/:id', '/runs/run%201')).toEqual({ id: 'run 1' });
    expect(() => inviteFromPath('/join/%E0%A4%A')).not.toThrow();
    expect(inviteFromPath('/join/%E0%A4%A')).toBeNull();
    expect(inviteFromPath('/join/abc')).toBe('abc');
    expect(() => flowOf('/flows/%E0%A4%A', new URLSearchParams())).not.toThrow();
  });

  it('2. a landed link for another login never replaces the one signed in here', async () => {
    let a = await auth();
    history.replaceState(null, '', `/#access_token=${jwt('u1', 'me@example.com')}&refresh_token=r1&expires_in=3600`);
    expect(a.consumeRedirect().kind).toBe('signin');
    expect(a.signedInUserId()).toBe('u1');
    a = await auth();
    history.replaceState(null, '', `/#access_token=${jwt('u2', 'them@example.com')}&refresh_token=r2&expires_in=3600`);
    const r = a.consumeRedirect();
    expect(r.kind).toBeNull();
    expect(r.error).toMatch(/already signed in/i);
    expect(a.signedInUserId()).toBe('u1');
    expect(location.hash).toBe('');
  });

  it('2b. a link this browser did not ask for must be confirmed; a link it asked for signs in straight away', async () => {
    let a = await auth();
    history.replaceState(null, '', `/#access_token=${jwt('u3', 'them@example.com')}&refresh_token=r3&expires_in=3600`);
    expect(a.consumeRedirect().kind).toBe('signin');
    expect(a.landedUnasked()).toBe(true);
    localStorage.clear();
    a = await auth();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    await a.sendLink('me@example.com');
    a = await auth();
    history.replaceState(null, '', `/#access_token=${jwt('u4', 'me@example.com')}&refresh_token=r4&expires_in=3600`);
    expect(a.consumeRedirect().kind).toBe('signin');
    expect(a.landedUnasked()).toBe(false);
  });

  it('3. a wrong password and an unconfirmed email answer with the same sentence', async () => {
    const a = await auth();
    const say: string[] = [];
    for (const code of ['invalid_credentials', 'email_not_confirmed']) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(JSON.stringify({ error_code: code }), { status: 400 })),
      );
      await a.signInWithPassword('x@example.com', 'password1').catch((e: Error) => say.push(e.message));
    }
    expect(say).toHaveLength(2);
    expect(say[0]).toBe(say[1]);
  });

  it('4. the console keeps a conversation for one login and one business only, and sign-out clears it', async () => {
    const a = await auth();
    history.replaceState(null, '', `/#access_token=${jwt('u1', 'me@example.com')}&refresh_token=r1&expires_in=3600`);
    a.consumeRedirect();
    a.chooseAccount('acct-1');
    const m = await import('../../packages/web/src/console/console-model');
    m.saveTurns([{ at: 1, who: 'you', text: 'private question' }]);
    expect(m.loadTurns()).toHaveLength(1);
    a.chooseAccount('acct-2');
    expect(m.loadTurns()).toEqual([]);
    a.chooseAccount('acct-1');
    expect(m.loadTurns()).toHaveLength(1);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    await a.signOut();
    expect(sessionStorage.getItem('fw.console.v1')).toBeNull();
  });

  it('5. a proposal shows the exact request it will send, not only the model summary', async () => {
    const { ProposalCard } = await import('../../packages/web/src/console/Console');
    const p = {
      id: 'p1',
      summary: 'Turn on the morning flow',
      method: 'POST' as const,
      path: '/supervisor/pause',
      body: {},
      kind: 'supervisor.pause',
      flow: null,
      state: 'open' as const,
    };
    const { container } = render(<ProposalCard p={p} canChange onMake={() => {}} onSkip={() => {}} />);
    expect(container.textContent).toContain('POST /supervisor/pause');
  });
});
