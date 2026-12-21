// The Office-as-hub checks for FW-C-227; run by probes/ui/office-hub.mjs (not on its own). Tier 0.
// fwd (or the hosted /v1) is stood in by a fetch stub answering GET /v1/office, /v1/team and /v1/projects.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveProvider } from '../../packages/web/src/api/live';
import { OfficePage } from '../../packages/web/src/office/OfficePage';
import { BottomNav, TopNav } from '../../packages/web/src/shell/Nav';
import { RouterProvider } from '../../packages/web/src/shell/router';
import { routeOf } from '../../packages/web/src/shell/routes';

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
let missing = false;
const notFound = () =>
  new Response(JSON.stringify({ error: { code: 'not_found', message: 'Not in the mirror.', details: {} } }), {
    status: 404,
    headers: { 'content-type': 'application/json' },
  });
const card = (id: string, level: string, name: string) => ({
  id, level, department: null, title: `${name} title`, name, default_name: name, archetype: `The ${id} archetype`,
  voice: null, default_voice: null, says: `${name} says hello.`, cares_about: null, judged_on: null, never: null,
  escalates: null, tier: 'small', face: 'spark', reports_to: id === 'ceo' ? null : 'ceo', flows: [], status: 'working',
});
beforeEach(() => {
  posts = [];
  missing = false;
  history.replaceState(null, '', '/office');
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
    if (url === '/v1/office') return missing ? notFound() : env(office);
    if (url === '/v1/team') return env({ teams: [{ key: 'main', brand: null, label: 'Your team', members: [card('ceo', 'ceo', 'Kevin'), card('coo', 'exec', 'Diane')] }] });
    if (url.startsWith('/v1/projects')) return env([]);
    return env({});
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const show = () =>
  render(
    <RouterProvider>
      <LiveProvider>
        <OfficePage />
      </LiveProvider>
    </RouterProvider>,
  );

describe('The Office is the hub (FW-C-227)', () => {
  it('puts Office in the main navigation where Team was, current on /office and on /team', () => {
    for (const path of ['/office', '/team']) {
      history.replaceState(null, '', path);
      render(
        <RouterProvider>
          <LiveProvider>
            <TopNav />
            <BottomNav />
          </LiveProvider>
        </RouterProvider>,
      );
      for (const bar of screen.getAllByRole('navigation', { name: 'Main' })) {
        const link = within(bar).getByRole('link', { name: 'Office' });
        expect(link.getAttribute('href')).toBe('/office');
        expect(link.getAttribute('aria-current')).toBe('page');
        expect(within(bar).queryByRole('link', { name: 'Team' })).toBeNull();
      }
      cleanup();
    }
  });

  it('opens /team as the Office on its Team view', async () => {
    expect(routeOf('/team')).not.toBeNull();
    history.replaceState(null, '', '/team');
    show();
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Team' }) as HTMLInputElement).checked).toBe(true));
    expect(await within(screen.getByRole('region', { name: 'Team' })).findAllByText(/Diane/)).toBeTruthy();
    expect(location.pathname).toBe('/office');
  });

  it('holds three places: Office, To-dos and Team (FW-C-253)', async () => {
    show();
    await waitFor(() => screen.getByRole('radio', { name: 'Office' }));
    const views = screen.getByRole('group', { name: 'View' });
    expect(within(views).getAllByRole('radio').map((r) => r.closest('label')?.textContent)).toEqual([
      'Office',
      'To-dos',
      'Team',
    ]);
    expect(screen.queryByRole('radio', { name: 'Projects' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Team' }));
    expect(await within(screen.getByRole('region', { name: 'Team' })).findAllByText(/Diane/)).toBeTruthy();
  });

  it('says it is waiting for the machine when the office has not been sent yet', async () => {
    missing = true;
    show();
    expect(await screen.findByText(/Waiting for/)).toBeTruthy();
    expect(screen.queryByText(/Could not load/)).toBeNull();
  });
});
