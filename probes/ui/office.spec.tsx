// The Office floor checks for FW-C-223; run by probes/ui/office.mjs (not on its own). Tier 0.
// fwd (or the hosted /v1) is stood in by a fetch stub answering GET /v1/office.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveProvider } from '../../packages/web/src/api/live';
import { OfficePage } from '../../packages/web/src/office/OfficePage';
import { routeOf, tabOf } from '../../packages/web/src/shell/routes';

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
beforeEach(() => {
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
  vi.stubGlobal('fetch', async (url: string) => {
    const env = (data: unknown) =>
      new Response(JSON.stringify({ data, as_of: now, head_seq: 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url === '/v1/office') return env(office);
    return env({});
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const show = () => render(<LiveProvider><OfficePage /></LiveProvider>);
const room = (name: string) => screen.getByLabelText(new RegExp(`^${name}:`));

describe('Office (FW-C-223)', () => {
  it('is the page at /office, under the Team tab', () => {
    expect(routeOf('/office')).toBe('office');
    expect(tabOf('/office')).toBe('/team');
  });

  it('leads with how many are working now and what waits on the Owner', async () => {
    show();
    await waitFor(() => room('Marketing'));
    const head = document.querySelector('header') as HTMLElement;
    expect(head.textContent).toMatch(/2\s*working now/);
    expect(head.textContent).toMatch(/2 of 4 run seats/);
    expect(within(head).getByText(/Waiting on you: 3/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/[–—]/);
  });

  it('draws every department as an office with an honest status, plus the staff and the building', async () => {
    show();
    await waitFor(() => room('Marketing'));
    expect(room('Marketing').getAttribute('aria-label')).toMatch(/2 working, 2 waiting on you/);
    expect(room('Sales').getAttribute('aria-label')).toMatch(/Not hired/);
    expect(room('Operations').getAttribute('aria-label')).toMatch(/Idle/);
    for (const n of ['Customers', 'Finance', 'Build', 'Shared staff', 'The building']) expect(room(n)).toBeTruthy();
    expect(screen.getByText('Watchdog')).toBeTruthy();
  });

  it('shows the kill switch as a shutter over the floor', async () => {
    office.kill_switch = true;
    show();
    expect(await screen.findByText('Stopped. Nothing runs until you start it again.')).toBeTruthy();
  });
});
