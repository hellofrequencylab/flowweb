// The hire checks for FW-C-243; run by probes/ui/office-hire.mjs (not on its own). Tier 0.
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
    dept('marketing', 'Marketing', { ...member('cmo', 'Rhonda', 'CMO', 'exec'), persona: { archetype: 'creator', dial: 'house', catchphrase: 'Make it sing.', pet_peeve: null, focus: 'Hosts first', avoid: null, success: null, hired_at: now }, suggested: 'creator' }, [member('m-out', 'Deb', 'Manager, outreach', 'manager', true, 'cmo')], [
      item('neighborhood-activation', 'Saturation Engine', 'running', { owner: 'm-out', running: 2, done_today: 3 }),
      item('host-moments', 'Host moments', 'waiting', { drafts_waiting: 2 }),
      item('local-pulse', 'Local pulse', 'next', { gate: 'not_due', schedule: { time: '06:00', days: 'weekdays' } }),
      
    ]),
    dept('sales', 'Sales', { ...member('cro', 'CRO', 'CRO', 'exec', false), suggested: 'hero' }, [], []),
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

const FIRST_DAY = 'First day: introduce yourself, say how you read this job, and plan your first week';
const dialog = () => screen.getByRole('dialog');
const next = () => fireEvent.click(within(dialog()).getByRole('button', { name: 'Next' }));
const radio = (group: string, name: string | RegExp) =>
  fireEvent.click(within(within(dialog()).getByRole('group', { name: group })).getByRole('radio', { name }));

describe('Hire a seat through a short interview that crafts its personality (FW-C-243)', () => {
  it('walks seat, job, name, personality and first day from New hire on the floor, then hires in order', async () => {
    show();
    await waitFor(() => room('Marketing'));
    expect(screen.queryByRole('button', { name: 'Done editing' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New hire' }));
    expect((within(dialog()).getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    radio('Which seat', 'CRO');
    next();
    fireEvent.change(within(dialog()).getByLabelText('What is the one thing they must get right?'), {
      target: { value: 'Only qualified deals' },
    });
    fireEvent.change(within(dialog()).getByLabelText('What should they never do?'), { target: { value: 'Discount without asking' } });
    fireEvent.change(within(dialog()).getByLabelText('How will you know in a month that it is working?'), {
      target: { value: 'Three partners signed' },
    });
    next();
    // Shuffle: three names, none already on the team.
    radio('How to name them', 'Shuffle');
    const names = ['Rhonda', 'Diane', 'Martin', 'Juniper', 'Deb'];
    const offered = within(dialog())
      .getAllByRole('button', { pressed: undefined })
      .filter((x) => x.hasAttribute('aria-pressed'))
      .map((x) => x.textContent);
    expect(offered).toHaveLength(3);
    expect(offered.some((n) => names.includes(String(n)))).toBe(false);
    // Type: a real public figure is refused, an ordinary name is fine.
    radio('How to name them', 'Type a name');
    fireEvent.change(within(dialog()).getByRole('textbox', { name: 'Name' }), { target: { value: 'Taylor Swift' } });
    expect(within(dialog()).getByRole('alert').textContent).toMatch(/public figure/);
    expect((within(dialog()).getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog()).getByRole('textbox', { name: 'Name' }), { target: { value: 'Vera' } });
    next();
    // Personality: the roster's suggestion is picked; 12 archetypes; the preview follows the choices.
    const arch = within(dialog()).getByRole('group', { name: 'Archetype' });
    expect(within(arch).getAllByRole('radio')).toHaveLength(12);
    expect((within(arch).getByRole('radio', { name: /The Hero/ }) as HTMLInputElement).checked).toBe(true);
    radio('Archetype', /The Sage/);
    radio('Dial', 'Theatrical');
    fireEvent.change(within(dialog()).getByLabelText('Catchphrase (optional)'), { target: { value: 'Show me the receipts.' } });
    fireEvent.change(within(dialog()).getByLabelText('Pet peeve (optional)'), { target: { value: 'reply-all' } });
    const pv = within(dialog()).getByRole('figure', { name: 'Preview' }).textContent ?? '';
    expect(pv).toContain('Show me the receipts.');
    expect(pv).toContain('reply-all');
    expect(pv).toContain('one very old spreadsheet');
    next();
    const brief = within(dialog()).getByRole('region', { name: 'First-day brief' }).textContent ?? '';
    expect(brief).toContain('Vera');
    expect(brief).toContain('The Sage');
    expect(brief).toContain('Only qualified deals');
    expect((within(dialog()).getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Hire Vera' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent('/v1/team/frequency/cro')).toEqual([
      { enabled: true },
      { settings: { name: 'Vera' } },
      {
        persona: {
          archetype: 'sage',
          dial: 'theatrical',
          catchphrase: 'Show me the receipts.',
          pet_peeve: 'reply-all',
          focus: 'Only qualified deals',
          avoid: 'Discount without asking',
          success: 'Three partners signed',
          hired: true,
        },
      },
      { task: { name: FIRST_DAY, run: true } },
    ]);
  });

  it('creates, names and crafts a new Shared Staff seat in one hire', async () => {
    show();
    await waitFor(() => room('Marketing'));
    fireEvent.click(screen.getByRole('button', { name: 'New hire' }));
    radio('Which seat', 'A new seat in Shared Staff');
    fireEvent.change(within(dialog()).getByLabelText('Seat title'), { target: { value: 'Copy Editor' } });
    next();
    next();
    const first = within(dialog())
      .getAllByRole('button')
      .find((x) => x.getAttribute('aria-pressed') === 'true');
    const picked = String(first?.textContent);
    next();
    next();
    fireEvent.click(within(dialog()).getByRole('checkbox'));
    fireEvent.click(within(dialog()).getByRole('button', { name: `Hire ${picked}` }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent('/v1/team/frequency/copy-editor')).toEqual([
      { title: 'Copy Editor', enabled: true, reports_to: 'coo', seat: { room: 'staff' } },
      { settings: { name: picked } },
      {
        persona: {
          archetype: 'everyman',
          dial: 'house',
          catchphrase: null,
          pet_peeve: null,
          focus: null,
          avoid: null,
          success: null,
          hired: true,
        },
      },
    ]);
  });

  it("shows a hired seat's personality and re-crafts only the persona", async () => {
    await panel('Marketing', /Rhonda\s*CMO/);
    const card = screen.getByRole('region', { name: "Rhonda's personality" });
    expect(card.textContent).toContain('The Creator');
    expect(card.textContent).toContain('Make it sing.');
    expect(card.textContent).toContain('Hosts first');
    fireEvent.click(within(card).getByRole('button', { name: 'Re-craft personality' }));
    expect(within(dialog()).queryByRole('group', { name: 'Which seat' })).toBeNull();
    next();
    radio('How to name them', 'Keep Rhonda');
    next();
    expect((within(dialog()).getByRole('radio', { name: /The Creator/ }) as HTMLInputElement).checked).toBe(true);
    radio('Dial', 'Straight');
    next();
    expect((within(dialog()).getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Save Rhonda' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent('/v1/team/frequency/cmo')).toEqual([
      {
        persona: {
          archetype: 'creator',
          dial: 'straight',
          catchphrase: 'Make it sing.',
          pet_peeve: null,
          focus: 'Hosts first',
          avoid: null,
          success: null,
        },
      },
    ]);
  });

  it('offers Onboard to a seat with no personality, and Hire with an interview to one not hired', async () => {
    await panel('Operations', /Diane\s*COO/);
    const card = screen.getByRole('region', { name: "Diane's personality" });
    expect(card.textContent).toMatch(/Not onboarded yet/);
    expect(within(card).getByRole('button', { name: 'Onboard Diane' })).toBeTruthy();
    cleanup();
    await panel('Sales', /CRO\s*CRO/);
    expect(screen.getByRole('button', { name: 'Hire' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hire with an interview' }));
    expect(within(dialog()).getByRole('heading').textContent).toBe('Hiring for CRO');
    expect(within(dialog()).queryByRole('group', { name: 'Which seat' })).toBeNull();
    expect(within(dialog()).getByLabelText('What is the one thing they must get right?')).toBeTruthy();
  });
});
