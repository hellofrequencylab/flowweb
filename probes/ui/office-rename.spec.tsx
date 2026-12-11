// The rename checks for FW-C-234; run by probes/ui/office-rename.mjs (not on its own). Tier 0.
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

const panel = async (dept: string, who: RegExp) => {
  show();
  await waitFor(() => room(dept));
  fireEvent.click(room(dept));
  fireEvent.click(screen.getByRole('button', { name: who }));
  return screen.findByRole('group', { name: 'Who holds this seat' });
};

describe('Rename a seat in its panel (FW-C-234)', () => {
  it('renames a seat in one write', async () => {
    await panel('Marketing', /Rhonda\s*CMO/);
    const form = screen.getByRole('form', { name: 'Rename Rhonda' });
    const box = within(form).getByRole('textbox', { name: 'Name' }) as HTMLInputElement;
    expect(box.value).toBe('Rhonda');
    expect((within(form).getByRole('button', { name: 'Rename' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: '  Rhonda Rae ' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(sent('/v1/team/frequency/cmo')).toEqual([{ settings: { name: 'Rhonda Rae' } }]));
  });

  it('renames the CEO, and an empty name goes back to the default', async () => {
    show();
    await waitFor(() => room('Marketing'));
    fireEvent.click(screen.getByRole('button', { name: 'Open Leadership' }));
    fireEvent.click(await screen.findByRole('button', { name: /Juniper\s*CEO/ }));
    const form = await screen.findByRole('form', { name: 'Rename Juniper' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), { target: { value: '' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(sent('/v1/team/frequency/ceo')).toEqual([{ settings: { name: null } }]));
  });

  it('a seat that is not hired has no rename', async () => {
    await panel('Sales', /CRO\s*CRO/);
    expect(screen.queryByRole('form', { name: /^Rename/ })).toBeNull();
  });
});
