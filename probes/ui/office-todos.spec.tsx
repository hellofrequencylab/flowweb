// The to-do checks for FW-C-228; run by probes/ui/office-todos.mjs (not on its own). Tier 0.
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
let posts: { url: string; body: unknown }[] = [];
beforeEach(() => {
  posts = [];
  const departments = [
    dept('marketing', 'Marketing', member('cmo', 'Rhonda', 'CMO', 'exec'), [member('m-out', 'Deb', 'Manager, outreach', 'manager', true, 'cmo')], [
      item('neighborhood-activation', 'Saturation Engine', 'running', { owner: 'm-out', running: 2, done_today: 3 }),
      item('host-moments', 'Host moments', 'waiting', { drafts_waiting: 2 }),
      item('local-pulse', 'Local pulse', 'next', { gate: 'not_due', schedule: { time: '06:00', days: 'weekdays' } }),
      item('t-abc1234', 'Call the venue', 'next', { kind: 'task', owner: 'm-out', dial: null, reason: 'To do.', due: todayKey }),
    ]),
    dept('sales', 'Sales', member('cro', 'CRO', 'CRO', 'exec', false), [], []),
    dept('operations', 'Operations', member('coo', 'Diane', 'COO', 'exec'), [], [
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
        leadership: [], departments, working_now: 2, waiting_on_you: 2, done_today: 3 },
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

const pick = (view: string) => {
  // FW-C-253: List, Board, Calendar and People are ways to show the To-dos place.
  if (!screen.queryByRole('radio', { name: view })) fireEvent.click(screen.getByRole('radio', { name: 'To-dos' }));
  fireEvent.click(screen.getByRole('radio', { name: view }));
};
const sent = (url: string) => posts.filter((p) => p.url === url).map((p) => p.body);

describe('To-dos in the Office (FW-C-228)', () => {
  it('adds a to-do from the List view for a hired department', async () => {
    show();
    await waitFor(() => room('Marketing'));
    pick('List');
    const form = screen.getByRole('form', { name: 'Add a to-do' });
    fireEvent.click(within(form).getByRole('radio', { name: /Operations · Diane/ }));
    fireEvent.change(within(form).getByRole('textbox', { name: 'Add a to-do' }), { target: { value: 'Book the hall' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(sent('/v1/team/frequency/coo')).toEqual([{ task: { name: 'Book the hall', due: null } }]));
    expect(within(form).queryByRole('radio', { name: /Sales/ })).toBeNull();
  });

  it("sends Leadership's direction to the chosen department's lead", async () => {
    show();
    await waitFor(() => room('Marketing'));
    const form = screen.getByRole('form', { name: 'Tell the office what to do' });
    fireEvent.click(within(form).getByRole('radio', { name: /Marketing · Rhonda/ }));
    fireEvent.change(within(form).getByRole('textbox', { name: 'Tell the office what to do' }), {
      target: { value: 'Plan the winter push' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sent('/v1/team/frequency/cmo')).toEqual([{ task: { name: 'Plan the winter push', due: null } }]));
    expect(await within(form).findByText(/Up next, held by Rhonda/)).toBeTruthy();
  });

  it('opens a to-do with who holds it, its due day, done and remove, and nothing that runs', async () => {
    show();
    await waitFor(() => room('Marketing'));
    fireEvent.click(room('Marketing'));
    fireEvent.click(screen.getAllByRole('button', { name: /Call the venue/ })[0] as HTMLElement);
    expect(await screen.findByText('Held by')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Run now' })).toBeNull();
    expect(screen.queryByRole('radio', { name: /Draft/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    await waitFor(() => expect(sent('/v1/team/frequency/m-out')).toContainEqual({ task: { id: 't-abc1234', done: true } }));
    fireEvent.click(within(document.querySelector('.dept-owners') as HTMLElement).getByRole('button', { name: 'Rhonda' }));
    await waitFor(() => expect(sent('/v1/team/frequency/cmo')).toContainEqual({ task: { id: 't-abc1234' } }));
  });

  it('puts a to-do due this week on its day in the Calendar', async () => {
    show();
    await waitFor(() => room('Marketing'));
    pick('Calendar');
    const cal = screen.getByRole('region', { name: 'This week' });
    const today = cal.querySelector('.cal-day.is-today') as HTMLElement;
    expect(within(today).getByRole('button', { name: /Call the venue/ })).toBeTruthy();
    expect(within(cal).getAllByRole('button', { name: /Call the venue/ }).length).toBe(1);
  });
});
