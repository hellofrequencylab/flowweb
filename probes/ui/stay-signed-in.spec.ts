// The checks for FW-C-244; run by probes/ui/stay-signed-in.mjs (not on its own). Tier 0.
// Supabase Auth and the hosted /v1 are stood in by a fetch stub. hosted/auth.ts reads its settings and the
// stored login when it loads, so each check loads a fresh copy.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SUPA = 'https://supa.example';
const SITE = 'https://flowweb.example';
const STORE = 'fw.hosted.session';

type Call = { method: string; url: string; body: unknown };
let calls: Call[] = [];
let answer: (c: Call) => { status: number; body?: unknown } | 'network' = () => ({ status: 200, body: {} });

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (tag: string) => `${b64({ alg: 'none' })}.${b64({ email: 'daniel@example.com', sub: 'u1', tag })}.sig`;
const now = () => Math.floor(Date.now() / 1000);
const stored = (tag: string, refresh: string, left: number) => ({
  access_token: jwt(tag),
  refresh_token: refresh,
  expires_at: now() + left,
  email: 'daniel@example.com',
});
const put = (s: unknown) => localStorage.setItem(STORE, JSON.stringify(s));
const tokens = (tag: string, refresh: string) => ({
  status: 200,
  body: { access_token: jwt(tag), refresh_token: refresh, expires_in: 3600, token_type: 'bearer' },
});
const renewals = () => calls.filter((c) => c.url.includes('grant_type=refresh_token'));

type Renewal = { kind: string; token?: string };
type Auth = {
  accessToken(): Promise<string | null>;
  signedInEmail(): string | null;
  renewAfterRejection(t: string | null): Promise<Renewal>;
};
function env() {
  vi.resetModules();
  vi.stubEnv('VITE_FW_HOSTED', '1');
  vi.stubEnv('VITE_SUPABASE_URL', SUPA);
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key-for-tests');
}
async function load(): Promise<Auth> {
  env();
  return (await import('../../packages/web/src/hosted/auth')) as unknown as Auth;
}

beforeEach(() => {
  calls = [];
  localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), SITE).toString();
      let body: unknown = init.body;
      try {
        body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
      } catch {
        /* not json */
      }
      const call = { method: (init.method ?? 'GET').toUpperCase(), url, body };
      calls.push(call);
      const a = answer(call);
      if (a === 'network') throw new TypeError('Failed to fetch');
      return new Response(a.body === undefined ? null : JSON.stringify(a.body), {
        status: a.status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Staying signed in to flowweb.app', () => {
  it('renews a few minutes before the token runs out', async () => {
    put(stored('old', 'r1', 200));
    const a = await load();
    answer = () => tokens('new', 'r2');
    expect(await a.accessToken()).toBe(jwt('new'));
    expect(renewals()).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(STORE)!).refresh_token).toBe('r2');
  });

  it('keeps the login when Supabase answers 500 or 429 while renewing', async () => {
    put(stored('old', 'r1', -10));
    const a = await load();
    answer = () => ({ status: 500, body: { error_code: 'unexpected_failure' } });
    await a.accessToken();
    answer = () => ({ status: 429, body: { error_code: 'over_request_rate_limit' } });
    await a.accessToken();
    expect(a.signedInEmail()).toBe('daniel@example.com');
    expect(localStorage.getItem(STORE)).not.toBeNull();
  });

  it('keeps the login when there is no network while renewing', async () => {
    put(stored('old', 'r1', -10));
    const a = await load();
    answer = () => 'network';
    expect(await a.accessToken()).toBe(jwt('old'));
    expect((await a.renewAfterRejection(jwt('old'))).kind).toBe('offline');
    expect(a.signedInEmail()).toBe('daniel@example.com');
  });

  it('uses the tokens another tab already renewed instead of spending its own old refresh token', async () => {
    put(stored('old', 'r1', -10));
    const a = await load();
    put(stored('other-tab', 'r2', 3600)); // another tab renewed while this one slept
    answer = () => ({ status: 400, body: { error_code: 'refresh_token_already_used' } });
    expect(await a.accessToken()).toBe(jwt('other-tab'));
    expect(renewals()).toHaveLength(0);
  });

  it('stays signed in when its refresh token was used by another tab a moment ago', async () => {
    put(stored('old', 'r1', -10));
    const a = await load();
    answer = () => {
      put(stored('other-tab', 'r2', 3600)); // the other tab finished first
      return { status: 400, body: { error_code: 'refresh_token_already_used' } };
    };
    expect(await a.accessToken()).toBe(jwt('other-tab'));
    expect(a.signedInEmail()).toBe('daniel@example.com');
  });

  it('signs out only when Supabase says the refresh token is gone', async () => {
    put(stored('old', 'r1', -10));
    const a = await load();
    answer = () => ({ status: 400, body: { error_code: 'refresh_token_not_found' } });
    expect(await a.accessToken()).toBeNull();
    expect(a.signedInEmail()).toBeNull();
    expect(localStorage.getItem(STORE)).toBeNull();
  });

  it('renews and retries once when /v1 turns a token down with 401', async () => {
    put(stored('old', 'r1', 3600));
    env();
    const { api } = await import('../../packages/web/src/api/client');
    let v1 = 0;
    answer = (c) => {
      if (c.url.includes('grant_type=refresh_token')) return tokens('new', 'r2');
      v1 += 1;
      return v1 === 1
        ? { status: 401, body: { error: { code: 'unauthorized', message: 'Your sign-in has expired.' } } }
        : { status: 200, body: { data: { paired_at: '2026-12-12T00:00:00Z' }, as_of: '2026-12-12T00:00:00Z' } };
    };
    await api.session();
    expect(renewals()).toHaveLength(1);
    expect(v1).toBe(2);
  });

  it('says "try again", not "sign in", when a 401 cannot be renewed because Supabase is down', async () => {
    put(stored('old', 'r1', 3600));
    env();
    const { api, onUnauthorized, UnreachableError } = await import('../../packages/web/src/api/client');
    let signInShown = false;
    onUnauthorized(() => {
      signInShown = true;
    });
    answer = (c) =>
      c.url.includes('grant_type=refresh_token')
        ? { status: 503 }
        : { status: 401, body: { error: { code: 'unauthorized', message: 'Your sign-in has expired.' } } };
    await expect(api.session()).rejects.toBeInstanceOf(UnreachableError);
    expect(signInShown).toBe(false);
    expect(localStorage.getItem(STORE)).not.toBeNull();
  });
});
