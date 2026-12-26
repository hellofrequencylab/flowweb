// The Office view checks for FW-C-225; run by probes/ui/office-views.mjs (not on its own). Tier 0.
// fwd (or the hosted /v1) is stood in by a fetch stub answering GET /v1/office.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveProvider } from '../../packages/web/src/api/live';
import { OfficePage } from '../../packages/web/src/office/OfficePage';

const now = new Date().toISOString();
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

describe('Office views (FW-C-225)', () => {
  it('switches to a list grouped by state, and a row opens its department on that item', async () => {
    show();
    await waitFor(() => room('Marketing'));
    for (const v of ['Office', 'To-dos', 'Team']) expect(screen.getByRole('radio', { name: v })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'To-dos' }));
    for (const v of ['List', 'Board', 'Calendar', 'People']) expect(screen.getByRole('radio', { name: v })).toBeTruthy();
    pick('List');
    const list = screen.getByRole('region', { name: 'All work' });
    for (const g of ['Waiting on you', 'In progress', 'Up next', 'Done today']) expect(within(list).getByText(g)).toBeTruthy();
    expect(within(list).getAllByRole('button', { name: /Host moments/ }).length).toBe(1);
    fireEvent.click(within(list).getByRole('button', { name: /Local pulse/ }));
    expect(await screen.findByText(/Local pulse reason\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Run now' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Whole floor' }));
    await waitFor(() => screen.getByRole('region', { name: 'All work' }));
  });

  it('shows a board of the whole business by state', async () => {
    show();
    await waitFor(() => room('Marketing'));
    pick('Board');
    const board = screen.getByRole('region', { name: 'Board' });
    for (const c of ['Up next', 'In progress', 'Waiting on you', 'Done today']) expect(within(board).getByText(c)).toBeTruthy();
    expect(within(board).getAllByRole('button', { name: /Daily digest/ }).length).toBe(1);
    expect(within(board).getAllByRole('button', { name: /Saturation Engine/ }).length).toBe(2);
  });

  it('lays out the week from each flow schedule and keeps the rest under No time set', async () => {
    show();
    await waitFor(() => room('Marketing'));
    pick('Calendar');
    const cal = screen.getByRole('region', { name: 'This week' });
    expect(within(cal).getByText('(today)')).toBeTruthy();
    expect(within(cal).getAllByRole('button', { name: /Daily digest/ }).length).toBe(7);
    expect(within(cal).getAllByRole('button', { name: /Local pulse/ }).length).toBe(5);
    expect(within(cal).getByText('No time set')).toBeTruthy();
    expect(within(cal).getAllByRole('button', { name: /Host moments/ }).length).toBe(1);
  });

  it('shows each hired seat and opens its department on that seat', async () => {
    show();
    await waitFor(() => room('Marketing'));
    pick('People');
    const people = screen.getByRole('region', { name: 'People' });
    for (const n of ['Rhonda', 'Deb', 'Diane', 'Martin']) expect(within(people).getByText(n)).toBeTruthy();
    expect(within(people).queryByText('CRO')).toBeNull();
    fireEvent.click(within(people).getByRole('button', { name: /Deb/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Deb\s*Manager, outreach/ }).getAttribute('aria-pressed')).toBe('true'));
  });
});
