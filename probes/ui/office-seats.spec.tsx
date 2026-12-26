// The seat, Leadership and Edit office checks for FW-C-229; run by probes/ui/office-seats.mjs (not on its own). Tier 0.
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
        ceo_items: [item('t-ceo1234', 'Pick who runs the winter push', 'next', { kind: 'task', owner: 'ceo', dial: null, reason: 'To do.' })], working_now: 2, waiting_on_you: 2, done_today: 3 },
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

describe('The rest of the Office design (FW-C-229)', () => {
  it('says who holds a seat and changes it in one write', async () => {
    show();
    await waitFor(() => room('Marketing'));
    fireEvent.click(room('Marketing'));
    fireEvent.click(screen.getByRole('button', { name: /Deb\s*Manager, outreach/ }));
    const who = await screen.findByRole('group', { name: 'Who holds this seat' });
    for (const h of ['AI', 'In person', 'Remote', 'Firm']) expect(within(who).getByRole('radio', { name: h })).toBeTruthy();
    expect((within(who).getByRole('radio', { name: 'AI' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/never changes the job, its rules, caps or approvals/)).toBeTruthy();
    fireEvent.click(within(who).getByRole('radio', { name: 'In person' }));
    await waitFor(() => expect(sent('/v1/team/frequency/m-out')).toEqual([{ holder: 'person' }]));
  });

  it("leaves a to-do with the CEO to decide, and Leadership opens with the CEO's to-dos", async () => {
    show();
    await waitFor(() => room('Marketing'));
    const form = screen.getByRole('form', { name: 'Tell the office what to do' });
    fireEvent.click(within(form).getByRole('radio', { name: 'Juniper decides' }));
    fireEvent.change(within(form).getByRole('textbox', { name: 'Tell the office what to do' }), {
      target: { value: 'Find a sponsor' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sent('/v1/team/frequency/ceo')).toEqual([{ task: { name: 'Find a sponsor', due: null } }]));
    fireEvent.click(screen.getByRole('button', { name: '1 with Juniper' }));
    expect(await screen.findByRole('button', { name: /Pick who runs the winter push/ })).toBeTruthy();
    expect(screen.getByText('With Juniper')).toBeTruthy();
  });

  it('puts Hire on each office that is not hired in Edit office mode', async () => {
    show();
    await waitFor(() => room('Marketing'));
    expect(screen.queryByRole('button', { name: /^Hire / })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit office' }));
    const hires = screen.getAllByRole('button', { name: /^Hire / });
    expect(hires.map((h) => h.textContent)).toEqual(['Hire CRO', 'Hire CCO', 'Hire CTO']);
    fireEvent.click(hires[0] as HTMLElement);
    await waitFor(() => expect(sent('/v1/team/frequency/cro')).toEqual([{ enabled: true }]));
  });

  it('shows who holds each seat in People, the CEO included', async () => {
    show();
    await waitFor(() => room('Marketing'));
    fireEvent.click(screen.getByRole('radio', { name: 'To-dos' }));
    fireEvent.click(screen.getByRole('radio', { name: 'People' }));
    const people = screen.getByRole('region', { name: 'People' });
    expect(within(people).getByText('Juniper')).toBeTruthy();
    expect(within(people).getByText(/COO · Operations · Remote/)).toBeTruthy();
    expect(within(people).getByText(/CMO · Marketing · AI/)).toBeTruthy();
  });
});
