// The opened-department checks for FW-C-224; run by probes/ui/office-department.mjs (not on its own). Tier 0.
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
      item('local-pulse', 'Local pulse', 'next', { gate: 'not_due' }),
    ]),
    dept('sales', 'Sales', member('cro', 'CRO', 'CRO', 'exec', false), [], []),
    dept('operations', 'Operations', member('coo', 'Diane', 'COO', 'exec'), [], []),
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

describe('Office departments (FW-C-224)', () => {
  it('opens a department with its people and its work by state, and goes back to the floor', async () => {
    show();
    await waitFor(() => room('Marketing'));
    fireEvent.click(room('Marketing'));
    for (const c of ['Up next', 'In progress', 'Waiting on you', 'Done today']) expect(screen.getAllByText(c).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Deb\s*Manager, outreach/ })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Saturation Engine/ }).length).toBe(2);
    fireEvent.click(screen.getByRole('button', { name: 'Whole floor' }));
    await waitFor(() => room('Marketing'));
  });

  it('runs a flow and hands it to a new owner through fwd', async () => {
    show();
    await waitFor(() => room('Marketing'));
    fireEvent.click(room('Marketing'));
    fireEvent.click(screen.getAllByRole('button', { name: /Local pulse/ })[0] as HTMLElement);
    expect(await screen.findByText(/Local pulse reason\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }));
    await waitFor(() => expect(posts.some((p) => p.url === '/v1/supervisor/flows/local-pulse/run')).toBe(true));
    fireEvent.click(within(document.querySelector('.dept-owners') as HTMLElement).getByRole('button', { name: 'Deb' }));
    await waitFor(() => expect(posts.some((p) => p.url === '/v1/team/frequency/m-out')).toBe(true));
    expect(posts.find((p) => p.url === '/v1/team/frequency/m-out')?.body).toEqual({ assign_flow: 'local-pulse' });
  });

  it('hires the chief of a department that is not hired yet', async () => {
    show();
    await waitFor(() => room('Sales'));
    fireEvent.click(room('Sales'));
    fireEvent.click(screen.getByRole('button', { name: /CRO, not hired/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Hire' }));
    await waitFor(() => expect(posts.some((p) => p.url === '/v1/team/frequency/cro')).toBe(true));
    expect(posts.find((p) => p.url === '/v1/team/frequency/cro')?.body).toEqual({ enabled: true });
  });

  it('opens the shared staff and the building without controls', async () => {
    show();
    await waitFor(() => room('The building'));
    fireEvent.click(room('The building'));
    expect(await screen.findByText('Watchdog')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Hire|Run now|Turn off/ })).toBeNull();
  });
});
