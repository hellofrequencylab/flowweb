// Page checks for FW-C-200, run by probes/hosted/site-ask.mjs. Tier 0.
// AskChange({ site, done }) from packages/web/src/site/AskChange.tsx: a form named "Ask for a change" with
// one text box and the button "Make this change on my playground". It sends POST /v1/sites/<site>/ask
// { text } (trimmed, nothing else), shows a waiting note while the machine works (the hosted site answers
// 202 { request_id } and the page reads /v1/hosted/requests/<id> until it is done), then the machine's
// reply, a link "Open the preview" for a preview_ready answer, and calls done(). A refused answer is
// shown as an alert with its reply and has no preview link.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const jwt = `${b64({ alg: 'none' })}.${b64({ sub: '00000000-0000-4000-8000-0000000000a1', email: 'me@example.com', exp: Math.floor(Date.now() / 1000) + 86400 })}.sig`;
  vi.stubEnv('VITE_FW_HOSTED', '1');
  vi.stubEnv('VITE_SUPABASE_URL', 'https://supa.example');
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key-for-tests');
  localStorage.setItem(
    'fw.hosted.session',
    JSON.stringify({ access_token: jwt, refresh_token: 'r1', expires_at: Math.floor(Date.now() / 1000) + 86400, email: 'me@example.com' }),
  );
});

import { AskChange } from '../../packages/web/src/site/AskChange';

const SITE = 'prj_shop';
type Call = { method: string; path: string; body: unknown };
let calls: Call[] = [];
let answer: Record<string, unknown> = {};
let polls = 0;
const env = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ data, as_of: new Date().toISOString(), head_seq: null, next_cursor: null }), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  polls = 0;
  answer = {
    status: 'preview_ready',
    copy: { id: 'c901', name: 'Playground', preview_url: 'https://preview.example/mine' },
    content_hash: 'a'.repeat(64),
    changed: ['sections/banner.liquid'],
    skipped: [],
    reply: 'The banner is green now.',
    agent_note: null,
    cost_usd: 0.02,
  };
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const u = new URL(String(input), location.origin);
    const method = (init.method ?? 'GET').toUpperCase();
    calls.push({ method, path: u.pathname, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
    if (method === 'POST' && u.pathname === `/v1/sites/${SITE}/ask`) return env({ request_id: 'req_1', status: 'queued' }, 202);
    if (method === 'GET' && u.pathname === '/v1/hosted/requests/req_1') {
      polls += 1;
      return env(polls < 2 ? { status: 'taken', result: null, error: null } : { status: 'done', result: answer, error: null });
    }
    return new Response(JSON.stringify({ error: { code: 'not_found', message: 'not here', details: {} } }), { status: 404, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const box = () => screen.getByRole('textbox', { name: /^Ask for a change/ });
const go = () => fireEvent.click(screen.getByRole('button', { name: 'Make this change on my playground' }));
const asks = () => calls.filter((c) => c.method === 'POST' && c.path === `/v1/sites/${SITE}/ask`);

describe('Ask for a site change in plain words', () => {
  it('sends only the words, waits, then shows the reply and the preview', async () => {
    const done = vi.fn();
    render(<AskChange site={SITE} done={done} />);
    expect(screen.getByRole('form', { name: 'Ask for a change' })).toBeTruthy();
    fireEvent.change(box(), { target: { value: '  Make the banner green ' } });
    go();
    await waitFor(() => expect(asks()).toHaveLength(1));
    expect(asks()[0]?.body).toEqual({ text: 'Make the banner green' });
    expect((await screen.findByRole('status')).textContent).toMatch(/Working on it/);
    const link = await screen.findByRole('link', { name: 'Open the preview' }, { timeout: 15000 });
    expect(link.getAttribute('href')).toBe('https://preview.example/mine');
    expect(screen.getByText('The banner is green now.')).toBeTruthy();
    expect(screen.getByText(/sections\/banner\.liquid/)).toBeTruthy();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('shows a refusal as a refusal, with no preview', async () => {
    answer = { status: 'refused', copy: null, content_hash: null, changed: [], skipped: [], reply: 'Prices are changed in the store admin, not here.', agent_note: null, cost_usd: 0 };
    render(<AskChange site={SITE} done={() => {}} />);
    fireEvent.change(box(), { target: { value: 'Halve every price' } });
    go();
    const alert = await screen.findByRole('alert', {}, { timeout: 15000 });
    expect(alert.textContent).toMatch(/Prices are changed in the store admin/);
    expect(screen.queryByRole('link', { name: 'Open the preview' })).toBeNull();
  });

  it('sends nothing without words', async () => {
    render(<AskChange site={SITE} done={() => {}} />);
    fireEvent.change(box(), { target: { value: '   ' } });
    go();
    await new Promise((r) => setTimeout(r, 100));
    expect(asks()).toHaveLength(0);
  });
});
