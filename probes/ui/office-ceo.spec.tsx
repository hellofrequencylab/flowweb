// The CEO plan checks for FW-C-232; run by probes/ui/office-ceo.mjs (not on its own). Tier 0.
// fwd (or the hosted /v1) is stood in by a fetch stub answering GET /v1/office and recording POSTs.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveProvider } from '../../packages/web/src/api/live';
import { OfficePage } from '../../packages/web/src/office/OfficePage';

const now = new Date().toISOString();
const d0 = new Date();
const todayKey = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`;
const member = (id: string, name: string, title: string, level: string, enabled = true, reports_to = 'ceo') => ({
  id, name, title, level, enabled, reports_to,
});
const item = (id: string, name: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, kind: 'flow', name, owner: null, status, gate: null, reason: `${name} reason.`, dial: 'draft',
  running: 0, checking: 0, drafts_waiting: 0, open_asks: 0, done_today: 0, failed_today: 0,
  schedule: null, started_at: null, ...extra,
});
const dept = (key: string, label: string, lead: ReturnType<typeof member>, members: ReturnType<typeof member>[], items: ReturnType<typeof item>[]) => {
  const working = items.reduce((n, i) => n + (i.running as number) + (i.checking as number), 0);
  const waiting = items.reduce((n, i) => n + (i.drafts_waiting as number) + (i.open_asks as number), 0);
  const done_today = items.reduce((n, i) => n + (i.done_today as number), 0);
  return { key, label, lead, hired: lead.enabled, members: [lead, ...members], items, working, waiting, done_today };
};
let office: Record<string, unknown>;
const seatBody = { title: 'Writer', enabled: true, reports_to: 'coo', seat: { room: 'staff', apps: ['writers-block'] } };
const plan = {
  answer: "I'll add a **Writer** to Shared Staff with Writer's Block, then have them start a first piece.",
  can_change: true,
  proposals: [
    { id: 'a', summary: "Add a Writer seat to Shared Staff with Writer's Block.", method: 'POST', path: '/team/frequency/writer', body: seatBody, kind: 'team.edit', flow: 'all' },
    { id: 'b', summary: 'Have the Writer draft a welcome piece now.', method: 'POST', path: '/team/frequency/writer', body: { task: { name: 'Draft a welcome piece', run: true } }, kind: 'team.edit', flow: 'all' },
  ],
};
let posts: { url: string; body: unknown }[] = [];
beforeEach(() => {
  posts = [];
  const departments = [
    dept('marketing', 'Marketing', member('cmo', 'Rhonda', 'CMO', 'exec'), [member('m-out', 'Deb', 'Manager, outreach', 'manager', true, 'cmo')], [
      item('neighborhood-activation', 'Saturation Engine', 'running', { owner: 'm-out', running: 2, done_today: 3 }),
      item('host-moments', 'Host moments', 'waiting', { drafts_waiting: 2 }),
      item('local-pulse', 'Local pulse', 'next', { gate: 'not_due', schedule: { time: '06:00', days: 'weekdays' } }),
      
    ]),
    dept('sales', 'Sales', member('cro', 'CRO', 'CRO', 'exec', false), [], []),
    dept('operations', 'Operations', { ...member('coo', 'Diane', 'COO', 'exec'), holder: 'remote' }, [], [
      item('daily-digest', 'Daily digest', 'next', { owner: 'coo', schedule: { time: '07:00', days: 'daily' } }),
    ]),
    dept('customers', 'Customers', member('cco', 'CCO', 'CCO', 'exec', false), [], []),
    dept('finance', 'Finance', member('cfo', 'Martin', 'CFO', 'exec'), [], []),
    dept('build', 'Build', member('cto', 'CTO', 'CTO', 'exec', false), [], []),
  ];
  office = {
    seats: { max: 4, used: 2 }, build_runs: 0, kill_switch: false, paused: false, waiting_on_you: 3, open_cards: 1,
    buildings: [
      { team: 'frequency', label: 'Frequency', brand: 'Frequency', ceo: member('ceo', 'Juniper', 'CEO', 'ceo', true, ''),
        leadership: [], departments,
        ceo_items: [item('t-ceo1234', 'Pick who runs the winter push', 'next', { kind: 'task', owner: 'ceo', dial: null, reason: 'To do.' })], working_now: 2, waiting_on_you: 2, done_today: 3 },
    ],
    pool: [{ id: 'scout', name: 'The Scout', title: 'Staff, shared pool' }],
    building: [{ id: 'watchdog', name: 'Watchdog', title: 'The building: moves stuck work up the ladder' }],
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const env = (data: unknown) =>
      new Response(JSON.stringify({ data, as_of: now, head_seq: 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
    if ((init.method ?? 'GET') === 'POST' && url === '/v1/assistant/console') {
      posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
      return env(plan);
    }
    if ((init.method ?? 'GET') === 'POST') {
      posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
      return env({ changed: true });
    }
    if (url === '/v1/assistant/console') return env(plan);
    if (url === '/v1/office') return env(office);
    return env({});
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const show = () => render(<LiveProvider><OfficePage /></LiveProvider>);
const room = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}:`) });

const sent = (url: string) => posts.filter((p) => p.url === url).map((p) => p.body);

const direct = async (text: string, to: string) => {
  show();
  await waitFor(() => room('Marketing'));
  const form = screen.getByRole('form', { name: 'Tell the office what to do' });
  fireEvent.click(within(form).getByRole('radio', { name: to }));
  fireEvent.change(within(form).getByRole('textbox', { name: 'Tell the office what to do' }), { target: { value: text } });
  fireEvent.click(within(form).getByRole('button', { name: 'Send' }));
};
const WRITER = "I want to create a writer in Shared Staff who has access to the Writer's Block app.";

describe('The CEO turns a direction into changes (FW-C-232)', () => {
  it('keeps the to-do with the CEO and asks the CEO for a plan', async () => {
    await direct(WRITER, 'Juniper decides');
    await waitFor(() => expect(sent('/v1/team/frequency/ceo')).toEqual([{ task: { name: WRITER, due: null } }]));
    await waitFor(() => expect(sent('/v1/assistant/console')).toHaveLength(1));
    expect(sent('/v1/assistant/console')[0]).toMatchObject({ question: WRITER, office: 'frequency' });
  });

  it("shows the CEO's answer with a card per change, and makes only the ones pressed", async () => {
    await direct(WRITER, 'Juniper decides');
    const planned = await screen.findByRole('region', { name: "Juniper's plan" });
    expect(within(planned).getByText(/to Shared Staff with Writer's Block, then have them start/)).toBeTruthy();
    const cards = within(planned).getAllByRole('group');
    expect(cards.map((c) => c.querySelector('legend')?.textContent)).toEqual([
      "Add a Writer seat to Shared Staff with Writer's Block.",
      'Have the Writer draft a welcome piece now.',
    ]);
    expect(sent('/v1/team/frequency/writer')).toEqual([]);
    fireEvent.click(within(cards[0] as HTMLElement).getByRole('button', { name: 'Make this change' }));
    await waitFor(() => expect(sent('/v1/team/frequency/writer')).toEqual([seatBody]));
    fireEvent.click(within(cards[1] as HTMLElement).getByRole('button', { name: 'Not now' }));
    expect(await within(cards[1] as HTMLElement).findByText('Left as it is.')).toBeTruthy();
    expect(sent('/v1/team/frequency/writer')).toEqual([seatBody]);
  });

  it('does not ask the CEO when the direction goes straight to a department', async () => {
    await direct('Plan the spring push', 'Marketing · Rhonda');
    await waitFor(() => expect(sent('/v1/team/frequency/cmo')).toEqual([{ task: { name: 'Plan the spring push', due: null } }]));
    expect(sent('/v1/assistant/console')).toEqual([]);
  });
});
