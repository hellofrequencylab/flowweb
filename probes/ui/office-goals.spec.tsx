// The standing goals checks for FW-C-240; run by probes/ui/office-goals.mjs (not on its own). Tier 0.
// fwd (or the hosted /v1) is stood in by a fetch stub answering GET /v1/office and recording POSTs.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveProvider } from '../../packages/web/src/api/live';
import { OfficePage } from '../../packages/web/src/office/OfficePage';

vi.mock('../../packages/web/src/hosted/auth', async (original) => ({
  ...((await original()) as object),
  accessToken: async () => 'test-session',
}));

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
    dept('finance', 'Finance', { ...member('cfo', 'Martin', 'CFO', 'exec'), duty: { name: 'Check AI spend and subscriptions', time: '07:00', on: true, notes: 'Claude plan, monthly', last_day: todayKey } }, [], []),
    dept('build', 'Build', member('cto', 'CTO', 'CTO', 'exec', false), [], []),
  ];
  office = {
    seats: { max: 4, used: 2 }, build_runs: 0, kill_switch: false, paused: false, waiting_on_you: 3, open_cards: 1,
    buildings: [
      { team: 'frequency', label: 'Frequency', brand: 'Frequency', ceo: member('ceo', 'Juniper', 'CEO', 'ceo', true, ''),
        leadership: [], departments,
        ceo_items: [],
        staff: [{ ...member('writer', 'Writer', 'Writer', 'staff', true, 'coo'), apps: ['writers-block'] }],
        staff_items: [
          item('t-wri1234', 'Draft the winter newsletter', 'next', { kind: 'task', owner: 'writer', dial: null, reason: 'To do.' }),
          item('t-wri5678', 'Write the host welcome', 'running', { kind: 'task', owner: 'writer', dial: null, reason: 'Writer is on it.', running: 1, run: 'running' }),
          item('t-wri9012', 'Plan the spring post', 'waiting', { kind: 'task', owner: 'writer', dial: null, reason: 'Writer finished it.', open_asks: 1, run: 'review', result: '# Spring is here\n\nThree small things to try this week.' }),
        ],
        working_now: 2, waiting_on_you: 2, done_today: 3 },
    ],
    pool: [{ id: 'scout', name: 'The Scout', title: 'Staff, shared pool' }],
    building: [{ id: 'watchdog', name: 'Watchdog', title: 'The building: moves stuck work up the ladder' }],
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const env = (data: unknown) =>
      new Response(JSON.stringify({ data, as_of: now, head_seq: 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
    if ((init.method ?? 'GET') === 'POST') {
      posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
      return env({ changed: true });
    }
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
const building = () => (office.buildings as Record<string, unknown>[])[0]!;

const goal = (extra: Record<string, unknown>) => ({
  id: 'g-abc123', role: 'm-out', seat: 'Deb', goal: 'Keep cutting signup drop-off', status: 'active', pass: 1,
  empty: 0, proposal: null, running: false, next_at: null, last_verdict: null, ...extra,
});
const openGoals = async () => {
  show();
  await waitFor(() => room('Marketing'));
  const b = screen.getByRole('region', { name: "Juniper's controls" });
  fireEvent.click(within(b).getByRole('button', { name: /^Goals/ }));
  return within(b).getByRole('region', { name: 'Standing goals' });
};

describe('Standing goals on the Leadership bar (FW-C-240)', () => {
  it('starts a goal for a seat in one write', async () => {
    const box = await openGoals();
    expect(within(box).getByText('No goals yet.')).toBeTruthy();
    const form = within(box).getByRole('group', { name: 'Start a goal' });
    fireEvent.change(within(form).getByRole('combobox', { name: 'Seat' }), { target: { value: 'writer' } });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Goal' }), { target: { value: 'Keep the newsletter weekly' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Start the goal' }));
    await waitFor(() => expect(sent('/v1/team/frequency/writer')).toEqual([{ goal: { goal: 'Keep the newsletter weekly' } }]));
  });

  it('shows the waiting proposal and sends a reject with its reason', async () => {
    building().goals = [goal({ status: 'waiting', proposal: 'Cut the host form to three fields.' })];
    const box = await openGoals();
    expect(screen.getByRole('button', { name: 'Goals, 1 waiting on you' })).toBeTruthy();
    const item = within(box).getByRole('listitem', { name: 'Deb: Keep cutting signup drop-off' });
    expect(within(item).getByText('Cut the host form to three fields.')).toBeTruthy();
    fireEvent.change(within(item).getByRole('textbox', { name: /Reason/ }), { target: { value: 'We tried that.' } });
    fireEvent.click(within(item).getByRole('button', { name: 'Reject' }));
    await waitFor(() =>
      expect(sent('/v1/team/frequency/m-out')).toEqual([{ goal: { id: 'g-abc123', verdict: 'reject', reason: 'We tried that.' } }]),
    );
  });

  it('wakes a sleeping goal and stops a running one', async () => {
    building().goals = [goal({ status: 'dormant', empty: 3 }), goal({ id: 'g-def456', role: 'writer', seat: 'Writer', goal: 'Keep the newsletter weekly', running: true })];
    const box = await openGoals();
    const asleep = within(box).getByRole('listitem', { name: 'Deb: Keep cutting signup drop-off' });
    expect(within(asleep).getByText(/Asleep: three passes found nothing worth doing/)).toBeTruthy();
    fireEvent.click(within(asleep).getByRole('button', { name: 'Wake it' }));
    await waitFor(() => expect(sent('/v1/team/frequency/m-out')).toEqual([{ goal: { id: 'g-abc123', wake: true } }]));
    const busy = within(box).getByRole('listitem', { name: 'Writer: Keep the newsletter weekly' });
    expect(within(busy).getByText(/Working on proposal 1/)).toBeTruthy();
    fireEvent.click(within(busy).getByRole('button', { name: 'Stop it' }));
    await waitFor(() => expect(sent('/v1/team/frequency/writer')).toEqual([{ goal: { id: 'g-def456', stop: true } }]));
  });

  it('keeps Goals on the bar when a person holds the CEO seat, and offers no seat that already keeps one', async () => {
    building().ceo = { ...(building().ceo as object), holder: 'person' };
    building().goals = [goal({})];
    const box = await openGoals();
    const seats = within(within(box).getByRole('group', { name: 'Start a goal' })).getAllByRole('option').map((o) => o.textContent);
    expect(seats.some((t) => /Deb/.test(t ?? ''))).toBe(false);
    expect(seats.some((t) => /Juniper/.test(t ?? ''))).toBe(false);
    expect(seats.some((t) => /Writer/.test(t ?? ''))).toBe(true);
  });
});
