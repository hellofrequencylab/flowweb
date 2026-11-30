// The Site page checks for FW-C-190; run by probes/ui/site-page.mjs (not on its own). Tier 0.
// The hosted /v1 and the auth server are stood in by a fetch stub. hosted/auth.ts reads its settings and
// the saved session when it loads, so both are put in place before any import.
//
// The surface these checks expect: SitePage renders an h1 "Your site" and, for each site from GET
// /v1/sites, the headings "Your playground", "Waiting for a yes" and "Releases". The signed-in person's
// playground (owner = their email) has a link "Open my playground", a "Reset to live" button that asks
// window.confirm first (POST /v1/sites/<site>/playgrounds/<copy>/reset) and a form with a "What changed"
// box and "Propose this change" (POST /v1/sites/<site>/proposals { copy_id, title, note }). With no
// playground there is "Make my playground" (POST .../playgrounds). Each open proposal is an article named by
// its title with a comment box "Comment on <title>" (POST .../proposals/<id>/comments { text }). Owners and
// admins also get "Make this live…", disabled with a reason on their own proposal or while checks have not
// passed; pressing it shows what will happen and a "Code from your authenticator app" box, and "Approve: make
// this live" first verifies the code with the auth server (POST /auth/v1/factors/<id>/challenge, then
// /verify) and only then sends POST .../proposals/<id>/publish with an empty body. Releases that are not
// live get "Put this back…" the same way (POST .../releases/<id>/restore). Helpers and viewers see neither.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ME = vi.hoisted(() => {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const email = 'me@example.com';
  const jwt = (tag: string) =>
    `${b64({ alg: 'none' })}.${b64({ sub: '00000000-0000-4000-8000-0000000000a1', email, tag, exp: Math.floor(Date.now() / 1000) + 86400 })}.sig`;
  vi.stubEnv('VITE_FW_HOSTED', '1');
  vi.stubEnv('VITE_SUPABASE_URL', 'https://supa.example');
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key-for-tests');
  localStorage.setItem(
    'fw.hosted.session',
    JSON.stringify({ access_token: jwt('first'), refresh_token: 'r1', expires_at: Math.floor(Date.now() / 1000) + 86400, email }),
  );
  return { email, first: jwt('first'), stepped: jwt('stepped') };
});

import { LiveProvider } from '../../packages/web/src/api/live';
import { PrefsProvider } from '../../packages/web/src/shell/prefs';
import { SitePage } from '../../packages/web/src/site/SitePage';

const SITE = 'prj_shop';
const FACTOR = '00000000-0000-4000-8000-0000000000f1';
type Call = { method: string; host: string; path: string; body: unknown; auth: string };
let calls: Call[] = [];
let role = 'admin';
let playgrounds: unknown[] = [];
let codeOk = true;

const site = () => ({
  id: SITE,
  name: 'Corner Shop',
  platform: 'fake',
  live: { copy_id: 'c002', content_hash: 'e'.repeat(64), published_at: '2026-11-20T10:00:00Z' },
  playgrounds,
  proposals: [
    { id: 'p1', copy_id: 'c101', content_hash: 'a'.repeat(64), title: 'New banner', note: 'For the sale', proposed_by: 'helper@example.com', created_at: '2026-11-29T10:00:00Z', preview_url: 'https://preview.example/p1', pr_url: null, checks: 'passed', status: 'open', comments: [{ by: 'helper@example.com', at: '2026-11-29T11:00:00Z', text: 'Ready when you are' }] },
    { id: 'p2', copy_id: 'c102', content_hash: 'b'.repeat(64), title: 'Footer links', note: '', proposed_by: ME.email, created_at: '2026-11-29T12:00:00Z', preview_url: null, pr_url: null, checks: 'passed', status: 'open', comments: [] },
    { id: 'p3', copy_id: 'c103', content_hash: 'c'.repeat(64), title: 'Old idea', note: '', proposed_by: 'helper@example.com', created_at: '2026-11-01T12:00:00Z', preview_url: null, pr_url: null, checks: 'passed', status: 'declined', comments: [] },
  ],
  releases: [
    { id: 'rel_0002', copy_id: 'c002', content_hash: 'e'.repeat(64), published_at: '2026-11-20T10:00:00Z', approved_by: 'owner@example.com', current: true },
    { id: 'rel_0001', copy_id: 'c001', content_hash: 'd'.repeat(64), published_at: null, approved_by: null, current: false },
  ],
});
const env = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ data, as_of: new Date().toISOString(), head_seq: null, next_cursor: null }), { status, headers: { 'content-type': 'application/json' } });
const plain = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

function stub() {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const u = new URL(String(input), location.origin);
    const method = (init.method ?? 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const p = u.pathname;
    calls.push({ method, host: u.host, path: p, body, auth: new Headers(init.headers ?? {}).get('authorization') ?? '' });
    if (u.host === 'supa.example') {
      if (p === '/auth/v1/user') return plain({ factors: [{ id: FACTOR, factor_type: 'totp', status: 'verified' }] });
      if (p === `/auth/v1/factors/${FACTOR}/challenge`) return plain({ id: 'ch_1' });
      if (p === `/auth/v1/factors/${FACTOR}/verify`)
        return codeOk ? plain({ access_token: ME.stepped, refresh_token: 'r2', expires_in: 3600 }) : plain({ error_code: 'mfa_verification_failed' }, 422);
      return plain({}, 404);
    }
    if (method === 'GET' && p === '/v1/accounts') return env([{ id: '00000000-0000-4000-8000-000000000001', name: 'Corner Shop', role, flows: null }]);
    if (method === 'GET' && p === '/v1/sites') return env([site()]);
    if (method === 'POST' && p.startsWith(`/v1/sites/${SITE}/`)) return env({ ok: true });
    return plain({ error: { code: 'not_found', message: 'not here', details: {} } }, 404);
  });
}
const show = () =>
  render(
    <PrefsProvider>
      <LiveProvider>
        <SitePage />
      </LiveProvider>
    </PrefsProvider>,
  );
const sent = (path: string) => calls.filter((c) => c.method === 'POST' && c.path === path);
const card = async (title: string) => screen.findByRole('article', { name: title });

beforeEach(() => {
  calls = [];
  role = 'admin';
  codeOk = true;
  playgrounds = [
    { copy_id: 'c900', owner: 'someone@example.com', preview_url: 'https://preview.example/theirs', changed: true },
    { copy_id: 'c901', owner: ME.email, preview_url: 'https://preview.example/mine', changed: true },
  ];
  stub();
  vi.stubGlobal('confirm', () => true);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Your site: playground, proposals and the one gate to the live site', () => {
  it('a helper sees their own playground, proposes its changes and resets it after confirming', async () => {
    role = 'helper';
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Your site' })).toBeTruthy();
    const open = await screen.findByRole('link', { name: 'Open my playground' });
    expect(open.getAttribute('href')).toBe('https://preview.example/mine');
    fireEvent.change(screen.getByRole('textbox', { name: /^What changed/ }), { target: { value: ' Sale banner ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Propose this change' }));
    await waitFor(() => expect(sent(`/v1/sites/${SITE}/proposals`)).toHaveLength(1));
    expect(sent(`/v1/sites/${SITE}/proposals`)[0]?.body).toEqual({ copy_id: 'c901', title: 'Sale banner', note: '' });

    vi.stubGlobal('confirm', () => false);
    fireEvent.click(screen.getByRole('button', { name: 'Reset to live' }));
    await new Promise((r) => setTimeout(r, 50));
    expect(sent(`/v1/sites/${SITE}/playgrounds/c901/reset`)).toHaveLength(0);
    vi.stubGlobal('confirm', () => true);
    fireEvent.click(screen.getByRole('button', { name: 'Reset to live' }));
    await waitFor(() => expect(sent(`/v1/sites/${SITE}/playgrounds/c901/reset`)).toHaveLength(1));
  });

  it('a helper or a viewer never sees a way to make anything live', async () => {
    for (const r of ['helper', 'viewer']) {
      role = r;
      show();
      const p1 = await card('New banner');
      expect(within(p1).getByText('Ready when you are')).toBeTruthy();
      expect(within(p1).getByRole('link', { name: 'Open the preview' }).getAttribute('href')).toBe('https://preview.example/p1');
      await waitFor(() => expect(calls.some((c) => c.path === '/v1/accounts')).toBe(true));
      await new Promise((ok) => setTimeout(ok, 50));
      expect(screen.queryByRole('button', { name: /Make this live/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /Put this back/ })).toBeNull();
      expect(screen.queryByRole('article', { name: 'Old idea' })).toBeNull();
      if (r === 'viewer') {
        expect(screen.queryByRole('button', { name: 'Propose this change' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Make my playground' })).toBeNull();
        fireEvent.change(within(p1).getByRole('textbox', { name: 'Comment on New banner' }), { target: { value: 'Looks good' } });
        fireEvent.click(within(p1).getByRole('button', { name: 'Comment' }));
        await waitFor(() => expect(sent(`/v1/sites/${SITE}/proposals/p1/comments`)).toHaveLength(1));
        expect(sent(`/v1/sites/${SITE}/proposals/p1/comments`)[0]?.body).toEqual({ text: 'Looks good' });
      }
      cleanup();
    }
  });

  it('an admin makes a preview live only after a code from their authenticator app', async () => {
    show();
    const p1 = await card('New banner');
    fireEvent.click(await within(p1).findByRole('button', { name: /^Make this live/ }));
    const code = await within(p1).findByRole('textbox', { name: /^Code from your authenticator app/ });
    expect(within(p1).getByText(/replaces what visitors to Corner Shop see/)).toBeTruthy();
    expect(sent(`/v1/sites/${SITE}/proposals/p1/publish`)).toHaveLength(0);
    fireEvent.change(code, { target: { value: '123 456' } });
    fireEvent.click(within(p1).getByRole('button', { name: /^Approve: make this live/ }));
    await waitFor(() => expect(sent(`/v1/sites/${SITE}/proposals/p1/publish`)).toHaveLength(1));
    const verify = sent(`/auth/v1/factors/${FACTOR}/verify`)[0];
    expect(verify?.body).toEqual({ challenge_id: 'ch_1', code: '123456' });
    const publish = sent(`/v1/sites/${SITE}/proposals/p1/publish`)[0];
    expect(calls.indexOf(verify as Call)).toBeLessThan(calls.indexOf(publish as Call));
    expect(publish?.body).toEqual({});
    expect(publish?.auth).toBe(`Bearer ${ME.stepped}`);
  });

  it('a wrong code approves nothing, and nobody approves their own proposal', async () => {
    codeOk = false;
    show();
    const p1 = await card('New banner');
    fireEvent.click(await within(p1).findByRole('button', { name: /^Make this live/ }));
    fireEvent.change(await within(p1).findByRole('textbox', { name: /^Code from/ }), { target: { value: '000000' } });
    fireEvent.click(within(p1).getByRole('button', { name: /^Approve: make this live/ }));
    expect(await within(p1).findByRole('alert')).toBeTruthy();
    expect(sent(`/v1/sites/${SITE}/proposals/p1/publish`)).toHaveLength(0);
    const own = within(await card('Footer links')).getByRole('button', { name: /^Make this live/ }) as HTMLButtonElement;
    expect(own.disabled).toBe(true);
    expect(within(await card('Footer links')).getByText(/someone else has to approve/)).toBeTruthy();
  });

  it('an admin puts an earlier release back with a code, and someone with no playground can make one', async () => {
    playgrounds = [];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Make my playground' }));
    await waitFor(() => expect(sent(`/v1/sites/${SITE}/playgrounds`)).toHaveLength(1));
    const releases = await screen.findByRole('list', { name: 'Releases' });
    expect(within(releases).getByText('Live now')).toBeTruthy();
    expect(within(releases).getAllByRole('button', { name: /^Put this back/ })).toHaveLength(1);
    fireEvent.click(within(releases).getByRole('button', { name: /^Put this back/ }));
    fireEvent.change(await within(releases).findByRole('textbox', { name: /^Code from/ }), { target: { value: '654321' } });
    fireEvent.click(within(releases).getByRole('button', { name: /^Approve: put this back/ }));
    await waitFor(() => expect(sent(`/v1/sites/${SITE}/releases/rel_0001/restore`)).toHaveLength(1));
    expect(sent(`/auth/v1/factors/${FACTOR}/verify`)).toHaveLength(1);
  });
});
