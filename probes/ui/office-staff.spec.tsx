// The Shared Staff seat checks for FW-C-230; run by probes/ui/office-staff.mjs (not on its own). Tier 0.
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
        ceo_items: [],
        staff: [{ ...member('writer', 'Writer', 'Writer', 'staff', true, 'coo'), apps: [] }],
        staff_items: [item('t-wri1234', 'Draft the winter newsletter', 'next', { kind: 'task', owner: 'writer', dial: null, reason: 'To do.' })],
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

describe('Seats in Shared Staff, with apps (FW-C-230)', () => {
  it('shows the seats added to Shared Staff and opens their to-dos', async () => {
    show();
    await waitFor(() => room('Shared staff'));
    fireEvent.click(room('Shared staff'));
    expect(await screen.findByRole('heading', { level: 2, name: 'Shared staff' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Writer\s*Writer/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Draft the winter newsletter/ })).toBeTruthy();
    const add = screen.getByRole('textbox', { name: 'Seat title' });
    fireEvent.change(add, { target: { value: 'Copy Editor' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add seat' }));
    await waitFor(() =>
      expect(sent('/v1/team/frequency/copy-editor')).toEqual([
        { title: 'Copy Editor', enabled: true, reports_to: 'coo', seat: { room: 'staff' } },
      ]),
    );
  });

  it("gives a seat Writer's Block in one write", async () => {
    show();
    await waitFor(() => room('Shared staff'));
    fireEvent.click(room('Shared staff'));
    fireEvent.click(await screen.findByRole('button', { name: /Writer\s*Writer/ }));
    const apps = await screen.findByRole('group', { name: "Apps this seat's work can go to" });
    const wb = within(apps).getByRole('checkbox', { name: "Writer's Block" }) as HTMLInputElement;
    expect(wb.checked).toBe(false);
    fireEvent.click(wb);
    await waitFor(() => expect(sent('/v1/team/frequency/writer')).toEqual([{ seat: { apps: ['writers-block'] } }]));
    expect(screen.getByText(/never sends or publishes/)).toBeTruthy();
  });

  it('lists a Shared Staff seat in People', async () => {
    show();
    await waitFor(() => room('Marketing'));
    fireEvent.click(screen.getByRole('radio', { name: 'To-dos' }));
    fireEvent.click(screen.getByRole('radio', { name: 'People' }));
    const people = screen.getByRole('region', { name: 'People' });
    expect(within(people).getByText(/Writer · Shared staff · AI/)).toBeTruthy();
  });
});
