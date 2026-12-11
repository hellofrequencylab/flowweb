// The hand out work checks for FW-C-237; run by probes/ui/office-dispatch.mjs (not on its own). Tier 0.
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
  return screen.findByRole('region', { name: 'Hand out work' });
};

describe('The CEO hands out work (FW-C-237)', () => {
  it('hands a direction to two seats in one write', async () => {
    const box = await ceoPanel();
    expect(within(box).getByText(/reviews them, may send a weak one back once, and writes you one answer/)).toBeTruthy();
    fireEvent.change(within(box).getByRole('textbox', { name: 'Direction' }), { target: { value: 'Plan the winter push' } });
    const first = within(box).getByRole('group', { name: 'Part 1' });
    fireEvent.change(within(first).getByRole('combobox', { name: 'Seat' }), { target: { value: 'm-out' } });
    fireEvent.change(within(first).getByRole('textbox', { name: 'Their to-do' }), { target: { value: 'Draft the winter post' } });
    fireEvent.click(within(box).getByRole('button', { name: 'Add a part' }));
    const second = within(box).getByRole('group', { name: 'Part 2' });
    fireEvent.change(within(second).getByRole('combobox', { name: 'Seat' }), { target: { value: 'writer' } });
    fireEvent.change(within(second).getByRole('textbox', { name: 'Their to-do' }), { target: { value: 'Write the host welcome' } });
    fireEvent.click(within(box).getByRole('button', { name: 'Hand it out' }));
    await waitFor(() =>
      expect(sent('/v1/team/frequency/ceo')).toEqual([
        {
          dispatch: {
            direction: 'Plan the winter push',
            work: [
              { role: 'm-out', task: 'Draft the winter post' },
              { role: 'writer', task: 'Write the host welcome' },
            ],
          },
        },
      ]),
    );
  });

  it('waits for a direction and every to-do, and offers at most five parts', async () => {
    const box = await ceoPanel();
    const go = () => within(box).getByRole('button', { name: 'Hand it out' }) as HTMLButtonElement;
    expect(go().disabled).toBe(true);
    fireEvent.change(within(box).getByRole('textbox', { name: 'Direction' }), { target: { value: 'Plan it' } });
    expect(go().disabled).toBe(true);
    for (let i = 0; i < 4; i++) fireEvent.click(within(box).getByRole('button', { name: 'Add a part' }));
    expect(within(box).getAllByRole('group', { name: /^Part / })).toHaveLength(5);
    expect(within(box).queryByRole('button', { name: 'Add a part' })).toBeNull();
    // A person-held seat and a seat that is not hired are not offered.
    const seats = within(within(box).getByRole('group', { name: 'Part 1' })).getAllByRole('option').map((o) => o.textContent);
    expect(seats.some((t) => /Diane/.test(t ?? ''))).toBe(false);
    expect(seats.some((t) => /CRO/.test(t ?? ''))).toBe(false);
  });

  it('shows each job, where each part is, and when the answer waits on you', async () => {
    building().jobs = [
      { id: 'j-1', direction: 'Plan the winter push', status: 'answered', created_at: now, sent_back: true, review: 't-rev1234',
        parts: [
          { role: 'm-out', seat: 'Deb', task: 'Draft the winter post', status: 'done' },
          { role: 'writer', seat: 'Writer', task: 'Write the host welcome', status: 'done' },
        ] },
      { id: 'j-2', direction: 'Find spring venues', status: 'working', created_at: now, sent_back: false, review: null,
        parts: [{ role: 'writer', seat: 'Writer', task: 'List ten venues', status: 'running' }] },
    ];
    await ceoPanel();
    const list = screen.getByRole('region', { name: 'Work handed out' });
    expect(within(list).getByText(/Answered. The answer waits on you in Leadership. One part was sent back once./)).toBeTruthy();
    expect(within(list).getByText('Deb: Draft the winter post (read by the CEO)')).toBeTruthy();
    expect(within(list).getByText(/The seats are on it./)).toBeTruthy();
    expect(within(list).getByText('Writer: List ten venues (working)')).toBeTruthy();
  });

  it('cannot hand out work from a CEO seat a person holds', async () => {
    building().ceo = { ...(building().ceo as object), holder: 'person' };
    show();
    await waitFor(() => room('Marketing'));
    fireEvent.click(screen.getByRole('button', { name: 'Open Leadership' }));
    fireEvent.click(await screen.findByRole('button', { name: /Juniper\s*CEO/ }));
    await screen.findByRole('group', { name: 'Who holds this seat' });
    expect(screen.queryByRole('region', { name: 'Hand out work' })).toBeNull();
  });
});
