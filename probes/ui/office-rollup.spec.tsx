// The morning brief checks for FW-C-235; run by probes/ui/office-rollup.mjs (not on its own). Tier 0.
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

const ceoPanel = async () => {
  show();
  await waitFor(() => room('Marketing'));
  fireEvent.click(screen.getByRole('button', { name: 'Open Leadership' }));
  fireEvent.click(await screen.findByRole('button', { name: /Juniper\s*CEO/ }));
  return screen.findByRole('region', { name: 'Morning brief' });
};

describe('The morning brief (FW-C-235)', () => {
  it('starts the morning brief from the CEO in one write', async () => {
    const brief = await ceoPanel();
    expect(within(brief).getByText(/Each chief reports on what their people did, then Juniper sums it up/)).toBeTruthy();
    fireEvent.change(within(brief).getByLabelText('Chiefs report at'), { target: { value: '07:45' } });
    fireEvent.change(within(brief).getByLabelText('Juniper writes the brief at'), { target: { value: '08:15' } });
    fireEvent.click(within(brief).getByRole('button', { name: 'Start the morning brief' }));
    await waitFor(() =>
      expect(sent('/v1/team/frequency/ceo')).toEqual([{ rollup: { on: true, chiefs_at: '07:45', ceo_at: '08:15' } }]),
    );
  });

  it('says when a running brief happens, and stops it', async () => {
    building().rollup = { on: true, chiefs_at: '08:00', ceo_at: '08:30', last_day: todayKey };
    const brief = await ceoPanel();
    expect(
      within(brief).getByText(
        new RegExp(`Every morning at 08:00 your chiefs report on their departments, and at 08:30 Juniper reads their reports and writes you one page.*Last brief ${todayKey}`),
      ),
    ).toBeTruthy();
    expect(within(brief).queryByRole('button', { name: 'Save times' })).toBeNull();
    fireEvent.click(within(brief).getByRole('button', { name: 'Stop the morning brief' }));
    await waitFor(() => expect(sent('/v1/team/frequency/ceo')).toEqual([{ rollup: { on: false } }]));
  });

  it('will not start a brief that comes before the chiefs report', async () => {
    const brief = await ceoPanel();
    fireEvent.change(within(brief).getByLabelText('Juniper writes the brief at'), { target: { value: '07:00' } });
    expect(within(brief).getByText('The brief comes after the chiefs report.')).toBeTruthy();
    expect((within(brief).getByRole('button', { name: 'Start the morning brief' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("has no morning brief on a chief's panel, nor on a CEO seat a person holds", async () => {
    show();
    await waitFor(() => room('Marketing'));
    fireEvent.click(room('Marketing'));
    fireEvent.click(screen.getByRole('button', { name: /Rhonda\s*CMO/ }));
    await screen.findByRole('region', { name: 'Daily duty' });
    expect(screen.queryByRole('region', { name: 'Morning brief' })).toBeNull();
    cleanup();
    building().ceo = { ...(building().ceo as object), holder: 'person' };
    show();
    await waitFor(() => room('Marketing'));
    fireEvent.click(screen.getByRole('button', { name: 'Open Leadership' }));
    fireEvent.click(await screen.findByRole('button', { name: /Juniper\s*CEO/ }));
    await screen.findByRole('group', { name: 'Who holds this seat' });
    expect(screen.queryByRole('region', { name: 'Morning brief' })).toBeNull();
  });
});
