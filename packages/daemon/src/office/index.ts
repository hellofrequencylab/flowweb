// FW-C-222: the Office, one read that says how much is working right now, where, and what waits on the
// Owner. It joins what fwd already knows: the teams and who owns which flow (team/), the Supervisor's
// flows, seats and live cycles (overseer/), the drafts waiting per flow, today's cycle reports and the
// ledger runs in flight. Nothing here is stored or invented: a flow with no owner sits in the department
// its catalog role belongs to (Operations when none), on the team of its project's brand.

import { type ArchetypeKey, archetypeFromLabel, type Persona } from '@fw/contracts/persona';
import type { Reader } from '@fw/eventlog';
import { flowRef } from '../overseer/copies.ts';
import { flowStream } from '../overseer/cycle.ts';
import { listDrafts } from '../overseer/drafts.ts';
import { type SupervisorDeps, supervisorView } from '../overseer/index.ts';
import { membershipView, teamKeyOf } from '../team/index.ts';
import { CEO_PRESETS, type Department, ROLES } from '../team/roles.ts';
import { type Duty, readDuties } from './duties.ts';
import { readGoals } from './goals.ts';
import { readJobs } from './jobs.ts';
import { readPersonas } from './persona.ts';
import { readRollups } from './rollup.ts';
import { RUN_STALE_MS } from './run.ts';
import { type Holder, readHolders, readSeatInfo } from './seats.ts';
import { readTasks } from './tasks.ts';

export const DEPARTMENTS: readonly Department[] = [
  'marketing',
  'sales',
  'operations',
  'customers',
  'finance',
  'build',
];
const LABEL: Record<Department, string> = {
  marketing: 'Marketing',
  sales: 'Sales',
  operations: 'Operations',
  customers: 'Customers',
  finance: 'Finance',
  build: 'Build',
};
const CHIEF: Record<string, Department> = {
  coo: 'operations',
  cmo: 'marketing',
  cro: 'sales',
  cco: 'customers',
  cfo: 'finance',
  cto: 'build',
};

/** What a piece of work is doing now, in the screen's words. */
export type ItemStatus = 'running' | 'checking' | 'waiting' | 'next' | 'held' | 'off' | 'done';

export interface OfficeItem {
  id: string;
  kind: 'flow' | 'run' | 'task';
  name: string;
  /** The role that owns it on this team, or null when no one does yet. */
  owner: string | null;
  status: ItemStatus;
  gate: string | null;
  reason: string;
  dial: string | null;
  running: number;
  checking: number;
  drafts_waiting: number;
  open_asks: number;
  done_today: number;
  failed_today: number;
  schedule: { time: string | null; days: string | null } | null;
  started_at: string | null;
  /** FW-C-228: a to-do's due date (YYYY-MM-DD), else null. */
  due?: string | null;
  /** FW-C-231: a to-do's last run: running, review (its result waits on the Owner), failed or stopped. */
  run?: 'running' | 'review' | 'failed' | 'stopped' | null;
  /** FW-C-231: what the seat's agent wrote, while it waits on the Owner. */
  result?: string | null;
}

export interface OfficeMember {
  id: string;
  name: string;
  title: string;
  /** FW-C-230: 'staff' is a seat the Owner put in Shared Staff. */
  level: 'ceo' | 'exec' | 'manager' | 'staff';
  enabled: boolean;
  /** FW-C-241: the personality the Owner gave this seat at hire, or null; owner-facing only. */
  persona?: Persona | null;
  /** FW-C-241: the archetype the roster suggests for this seat, the hire flow's starting point. */
  suggested?: ArchetypeKey | null;
  reports_to: string | null;
  /** FW-C-229: who holds the seat. */
  holder: Holder;
  /** FW-C-230: the FlowWeb apps this seat's work can go to. */
  apps: string[];
  /** FW-C-233: the work this seat does every day on its own, or null. */
  duty?: Omit<Duty, 'last_task'> | null;
}

export interface OfficeDepartment {
  key: Department;
  label: string;
  lead: OfficeMember | null;
  hired: boolean;
  members: OfficeMember[];
  items: OfficeItem[];
  working: number;
  waiting: number;
  done_today: number;
}

export interface OfficeBuilding {
  team: string;
  label: string;
  brand: string | null;
  ceo: OfficeMember;
  /** Managers who report straight to the CEO. */
  leadership: OfficeMember[];
  departments: OfficeDepartment[];
  /** FW-C-229: to-dos the CEO holds ("the CEO decides"), shown in Leadership. */
  ceo_items: OfficeItem[];
  /** FW-C-230: seats the Owner added to Shared Staff, and the to-dos they hold. */
  staff: OfficeMember[];
  staff_items: OfficeItem[];
  working_now: number;
  waiting_on_you: number;
  done_today: number;
  /** FW-C-235: the morning brief: chiefs report at chiefs_at, the CEO writes one page at ceo_at. Null when never set. */
  rollup?: { on: boolean; chiefs_at: string; ceo_at: string; last_day: string | null } | null;
  /** FW-C-236: work the CEO handed out: open jobs, and those answered or failed today. */
  jobs?: OfficeJob[];
  /** FW-C-239: standing goals the business's seats keep, and the proposal each has waiting on the Owner. */
  goals?: OfficeGoal[];
}

export interface OfficeGoal {
  id: string;
  role: string;
  seat: string;
  goal: string;
  status: 'active' | 'waiting' | 'dormant' | 'stopped';
  pass: number;
  /** Empty or failed passes in a row. */
  empty: number;
  /** The proposal waiting on the Owner (status waiting). */
  proposal: string | null;
  /** Running: a pass is on it now. */
  running: boolean;
  next_at: string | null;
  last_verdict: { pass: number; verdict: 'approved' | 'rejected'; reason: string | null } | null;
}

export interface OfficeJob {
  id: string;
  direction: string;
  status: 'working' | 'reviewing' | 'answered' | 'failed';
  created_at: string;
  sent_back: boolean;
  parts: {
    role: string;
    seat: string;
    task: string;
    status: 'running' | 'review' | 'failed' | 'done' | 'next';
  }[];
  review: string | null;
}

export interface OfficeView {
  seats: { max: number; used: number };
  /** Ledger runs in flight (build work), counted apart from the Supervisor's seats. */
  build_runs: number;
  kill_switch: boolean;
  paused: boolean;
  /** Open decision cards plus drafts waiting for the Owner, across every team. */
  waiting_on_you: number;
  open_cards: number;
  buildings: OfficeBuilding[];
  pool: { id: string; name: string; title: string }[];
  building: { id: string; name: string; title: string }[];
}

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : null);

function setting(r: Reader, key: string): Record<string, unknown> {
  const v = r.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key])?.value;
  try {
    const o = v ? JSON.parse(v) : null;
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}

/** The team key a project belongs to: its brand's team, else the Owner's own. */
function teamOfProject(labels: Record<string, unknown>, teams: Set<string>, project: unknown): string {
  const brand = (labels[String(project ?? '')] as { brand?: unknown } | undefined)?.brand;
  const key = typeof brand === 'string' ? teamKeyOf(brand) : '';
  return teams.has(key) ? key : 'main';
}

export interface OfficeDeps extends SupervisorDeps {
  repoRoot: string;
  fwHome: string;
}

export function officeView(d: OfficeDeps): OfficeView {
  const { reader } = d;
  const now = d.now?.() ?? new Date();
  const sup = supervisorView(d);
  const live = d.inFlight?.() ?? {};
  const teams = membershipView(reader).teams;
  const teamKeys = new Set(teams.map((t) => t.key));
  const labels = setting(reader, 'project_labels');
  const holders = readHolders(reader);
  const seatInfo = readSeatInfo(reader);
  const duties = readDuties(reader);
  const personas = readPersonas(reader);
  const rollups = readRollups(reader);
  const allTasks = readTasks(reader);
  const jobs = readJobs(reader);
  const goals = readGoals(reader);
  const owners = setting(reader, 'team_flow_ownership') as Record<string, { team?: unknown; role?: unknown }>;

  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const today = new Map<string, { done: number; failed: number }>();
  for (const r of reader.all<Row>(
    `SELECT json_extract(body, '$.flow') AS flow, json_extract(body, '$.outcome') AS outcome
       FROM status_reports WHERE kind = 'run' AND period_to >= ?`,
    [midnight.toISOString()],
  )) {
    const k = str(r.flow);
    if (!k) continue;
    const t = today.get(k) ?? { done: 0, failed: 0 };
    if (r.outcome === 'failed') t.failed++;
    else t.done++;
    today.set(k, t);
  }
  const catalogDept = new Map<string, Department>();
  for (const role of ROLES)
    if (role.level === 'manager' && role.department)
      for (const f of role.flows) catalogDept.set(f, role.department);

  const cards =
    reader.get<{ n: number }>("SELECT COUNT(*) AS n FROM decision_cards WHERE status = 'open'")?.n ?? 0;
  const kill = sup.kill_switch;

  // Each team's departments, filled below.
  const built = teams.map((t) => {
    const profiles = t.setup?.profiles ?? {};
    const member = (m: (typeof t.members)[number]): OfficeMember => {
      const named = str((profiles as Record<string, Record<string, unknown>>)[m.id]?.name);
      const preset = m.id === 'ceo' ? (t.brand ? CEO_PRESETS[t.key]?.name : 'Kevin') : undefined;
      // FW-C-234: a name the Owner gave the seat wins over the setup profile and the preset.
      const name = m.name !== m.title ? m.name : named || (preset ?? m.name);
      const info = seatInfo[t.key]?.[m.id] ?? {};
      const core = m.id === 'ceo' || m.id in CHIEF;
      return {
        id: m.id,
        name,
        title: m.title,
        level:
          m.id === 'ceo'
            ? 'ceo'
            : m.id in CHIEF
              ? 'exec'
              : !core && info.room === 'staff'
                ? 'staff'
                : 'manager',
        enabled: m.enabled !== false,
        reports_to: m.reports_to ?? (m.id === 'ceo' ? null : 'ceo'),
        holder: holders[t.key]?.[m.id] ?? 'agent',
        apps: [...(info.apps ?? [])],
        persona: personas[t.key]?.[m.id] ?? null,
        suggested: archetypeFromLabel(
          m.id === 'ceo' && t.brand
            ? (CEO_PRESETS[t.key]?.archetype ?? null)
            : ROLES.find((r) => r.id === m.id)?.archetype,
        ),
        duty: (() => {
          const duty = duties[t.key]?.[m.id];
          if (!duty) return null;
          const { last_task: _, ...shown } = duty;
          return shown;
        })(),
      };
    };
    const members = t.members.map(member);
    const byId = new Map(members.map((m) => [m.id, m]));
    const deptOf = (id: string | null): Department | null => {
      for (let at = id, i = 0; at && i < 20; i++) {
        if (at in CHIEF) return CHIEF[at] as Department;
        at = byId.get(at)?.reports_to ?? null;
      }
      return null;
    };
    const departments = DEPARTMENTS.map((key): OfficeDepartment => {
      const lead = members.find((m) => CHIEF[m.id] === key) ?? null;
      const staff = members.filter((m) => m.level === 'manager' && deptOf(m.id) === key);
      return {
        key,
        label: LABEL[key],
        lead,
        hired: !!lead?.enabled,
        members: lead ? [lead, ...staff] : staff,
        items: [],
        working: 0,
        waiting: 0,
        done_today: 0,
      };
    });
    return {
      t,
      deptOf,
      byId,
      building: {
        team: t.key,
        label: t.label,
        brand: t.brand,
        ceo: byId.get('ceo') ?? {
          id: 'ceo',
          name: 'Kevin',
          title: 'CEO',
          level: 'ceo',
          enabled: true,
          reports_to: null,
          holder: 'agent',
          apps: [],
        },
        leadership: members.filter((m) => m.level === 'manager' && deptOf(m.id) === null),
        departments,
        ceo_items: [] as OfficeItem[],
        staff: members.filter((m) => m.level === 'staff'),
        staff_items: [] as OfficeItem[],
        working_now: 0,
        waiting_on_you: 0,
        done_today: 0,
        rollup: rollups[t.key]
          ? {
              on: rollups[t.key]!.on,
              chiefs_at: rollups[t.key]!.chiefs_at,
              ceo_at: rollups[t.key]!.ceo_at,
              last_day: rollups[t.key]!.day,
            }
          : null,
        jobs: jobs
          .filter(
            (j) =>
              j.team === t.key &&
              (j.status === 'working' || j.status === 'reviewing' || j.created_at >= midnight.toISOString()),
          )
          .map((j) => ({
            id: j.id,
            direction: j.direction,
            status: j.status,
            created_at: j.created_at,
            sent_back: j.sent_back,
            review: j.review,
            parts: j.parts.map((p) => {
              const task = allTasks.find((x) => x.id === p.task);
              return {
                role: p.role,
                seat: byId.get(p.role)?.name ?? p.role,
                task: task?.name ?? p.task,
                status: task?.done ? 'done' : (task?.run?.status ?? 'next'),
              };
            }),
          })),
        goals: goals
          .filter((g) => g.team === t.key)
          .slice(-10)
          .map((g) => {
            const task = g.task ? allTasks.find((x) => x.id === g.task) : undefined;
            const v = g.verdicts.at(-1);
            return {
              id: g.id,
              role: g.role,
              seat: byId.get(g.role)?.name ?? g.role,
              goal: g.goal,
              status: g.status,
              pass: g.pass,
              empty: g.empty,
              proposal: g.status === 'waiting' ? (task?.run?.result ?? null) : null,
              running: task?.run?.status === 'running',
              next_at: g.next_at,
              last_verdict: v ? { pass: v.pass, verdict: v.verdict, reason: v.reason } : null,
            };
          }),
      } satisfies OfficeBuilding,
    };
  });
  const find = (team: string) => built.find((b) => b.t.key === team) ?? built[0];

  let drafts = 0;
  for (const f of sup.flows) {
    if (f.archived) continue;
    const base = flowRef('', f.key).base;
    const owner = owners[f.key];
    const ownerTeam = typeof owner?.team === 'string' && teamKeys.has(owner.team) ? owner.team : null;
    const b = find(ownerTeam ?? teamOfProject(labels, teamKeys, flowStream(d.repoRoot, base)?.project_id));
    if (!b) continue;
    const role = ownerTeam && typeof owner?.role === 'string' && b.byId.has(owner.role) ? owner.role : null;
    const dept = (role ? b.deptOf(role) : null) ?? catalogDept.get(base) ?? 'operations';
    let waiting = 0;
    try {
      waiting = listDrafts(d.repoRoot, d.fwHome, f.key).filter(
        (x) => x.status === 'waiting_for_owner',
      ).length;
    } catch {
      waiting = 0;
    }
    drafts += waiting;
    const running = Math.max(0, live[f.key] ?? 0);
    const day = today.get(f.key) ?? { done: 0, failed: 0 };
    const status: ItemStatus = !f.enabled
      ? 'off'
      : running > 0
        ? 'running'
        : waiting > 0 || f.open_asks > 0
          ? 'waiting'
          : f.state === 'ready' || f.gate === 'not_due'
            ? 'next'
            : 'held';
    const item: OfficeItem = {
      id: f.key,
      kind: 'flow',
      name: f.name,
      owner: role,
      status,
      gate: f.gate,
      reason: f.reason,
      dial: f.dial,
      running,
      checking: 0,
      drafts_waiting: waiting,
      open_asks: f.open_asks,
      done_today: day.done,
      failed_today: day.failed,
      schedule: f.schedule ? { time: f.schedule.time, days: f.schedule.days } : null,
      started_at: null,
    };
    b.building.departments.find((x) => x.key === dept)?.items.push(item);
  }

  // Ledger runs in flight: build work, on the team of the run's project.
  const runs = reader.all<Row>(
    `SELECT r.id, r.project_id, r.status, r.started_at, r.queued_at, w.ledger_row_id AS row_id
       FROM runs r JOIN work_orders w ON w.id = r.work_order_id
      WHERE r.status IN ('starting','running','validating') ORDER BY r.queued_at`,
  );
  for (const r of runs) {
    const b = find(teamOfProject(labels, teamKeys, r.project_id));
    const checking = r.status === 'validating';
    b?.building.departments
      .find((x) => x.key === 'build')
      ?.items.push({
        id: String(r.id),
        kind: 'run',
        name: str(r.row_id) ?? String(r.id),
        owner: null,
        status: checking ? 'checking' : 'running',
        gate: null,
        reason: checking ? 'Being checked.' : 'Running.',
        dial: null,
        running: checking ? 0 : 1,
        checking: checking ? 1 : 0,
        drafts_waiting: 0,
        open_asks: 0,
        done_today: 0,
        failed_today: 0,
        schedule: null,
        started_at: str(r.started_at) ?? str(r.queued_at),
      });
  }

  let reviews = 0;
  // FW-C-228: the Owner's to-dos, in the department of the seat that holds each one. Done ones show for the day.
  const dayStart = midnight.toISOString();
  for (const t of readTasks(reader)) {
    if (t.done && (t.done_at ?? '') < dayStart) continue;
    const b = built.find((x) => x.t.key === t.team);
    if (!b) continue;
    const role = b.byId.has(t.role) ? t.role : null;
    const shared = role !== null && b.byId.get(role)?.level === 'staff';
    const dept = role && !shared ? b.deptOf(role) : null;
    // The CEO's own to-dos, and any held by a seat with no department, sit with Leadership; Shared Staff's with them.
    const list = shared
      ? b.building.staff_items
      : dept
        ? b.building.departments.find((x) => x.key === dept)?.items
        : b.building.ceo_items;
    // FW-C-231: a run moves the to-do across the board: In progress, then Waiting on you with its result.
    const seat = role ? (b.byId.get(role)?.name ?? role) : 'The seat';
    const stale = t.run?.status === 'running' && now.getTime() - Date.parse(t.run.started_at) > RUN_STALE_MS;
    const run = t.done || !t.run ? null : stale ? 'stopped' : t.run.status;
    const status: ItemStatus = t.done
      ? 'done'
      : run === 'running'
        ? 'running'
        : run === 'review'
          ? 'waiting'
          : run === 'failed' || run === 'stopped'
            ? 'held'
            : 'next';
    const reason = t.done
      ? 'Done.'
      : run === 'running'
        ? `${seat} is on it.`
        : run === 'review'
          ? `${seat} finished it. Read it, then mark it done or run it again.`
          : run === 'failed'
            ? (t.run?.error ?? 'The run failed.')
            : run === 'stopped'
              ? 'The run stopped before it finished. Run it again.'
              : t.due
                ? `To do by ${t.due}.`
                : 'To do.';
    if (run === 'review') reviews++;
    list?.push({
      id: t.id,
      kind: 'task',
      name: t.name,
      owner: role,
      status,
      gate: null,
      reason,
      dial: null,
      running: run === 'running' ? 1 : 0,
      checking: 0,
      drafts_waiting: 0,
      open_asks: run === 'review' ? 1 : 0,
      done_today: t.done ? 1 : 0,
      failed_today: 0,
      schedule: null,
      started_at: run === 'running' ? (t.run?.started_at ?? null) : null,
      due: t.due,
      run,
      result: run === 'review' ? (t.run?.result ?? null) : null,
    });
  }

  for (const { building } of built) {
    for (const dep of building.departments) {
      dep.working = dep.items.reduce((n, i) => n + i.running + i.checking, 0);
      dep.waiting = dep.items.reduce((n, i) => n + i.drafts_waiting + i.open_asks, 0);
      dep.done_today = dep.items.reduce((n, i) => n + i.done_today, 0);
      building.working_now += dep.working;
      building.waiting_on_you += dep.waiting;
      building.done_today += dep.done_today;
    }
    // FW-C-231: to-dos held in Leadership and Shared Staff count too, when they run or wait on the Owner.
    for (const i of [...building.ceo_items, ...building.staff_items]) {
      building.working_now += i.running;
      building.waiting_on_you += i.open_asks;
      building.done_today += i.done_today;
    }
  }
  const pick = (level: string) =>
    ROLES.filter((r) => r.level === level).map((r) => ({ id: r.id, name: r.name, title: r.title }));
  return {
    seats: { max: sup.max_concurrent, used: sup.running },
    build_runs: runs.length,
    kill_switch: kill,
    paused: sup.paused,
    waiting_on_you: cards + drafts + reviews,
    open_cards: cards,
    buildings: built.map((b) => b.building),
    pool: pick('staff'),
    building: pick('building'),
  };
}
