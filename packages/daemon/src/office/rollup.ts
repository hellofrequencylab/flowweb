// FW-C-235: the morning brief. Work flows up the chart, as in a well-run office: at one time each morning every
// chief whose department has seats or flows gets a to-do, "Department report for the CEO", and its run reads what
// its people did since yesterday (their to-do results, their duties, the flows they own). At a later time the CEO
// gets "Morning brief for the Owner", and that run reads the chiefs' reports. The brief waits on the Owner like
// any result; once it is written, the chiefs' reports it read are marked done, so the Owner reads one page, not
// seven. It is switched on per business in settings('office_rollup') through POST /v1/team/{team}/ceo { rollup }
// (team.edit, no schema change). Like every office run it never sends, posts, publishes or spends.
import type { ActorKind, Reader, Writer } from '@fw/eventlog';
import { ownerActor } from '@fw/ledger';
import { supervisorView } from '../overseer/index.ts';
import { membershipView, TeamError } from '../team/index.ts';
import { readFlowOwners } from '../team/ownership.ts';
import { localNow } from './duties.ts';
import { readHolders } from './seats.ts';
import { changeTask, type OfficeTask, readTasks } from './tasks.ts';

export const ROLLUP_KEY = 'office_rollup';
export const REPORT_TASK = 'Department report for the CEO';
export const BRIEF_TASK = 'Morning brief for the Owner';
const CHIEFS = ['coo', 'cmo', 'cro', 'cco', 'cfo', 'cto'];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** The CEO waits this long past its time for a chief still writing, then writes the brief without it. */
const WAIT_MIN = 60;
const DAY_MS = 86_400_000;
const CLIP = 3_000;

export interface Rollup {
  on: boolean;
  chiefs_at: string;
  ceo_at: string;
  /** The local day the chiefs were last asked, the report to-do of each chief that day, and the brief's. */
  day: string | null;
  reports: Record<string, string>;
  brief: string | null;
}

export function readRollups(r: Reader): Record<string, Rollup> {
  const v = r.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [ROLLUP_KEY])?.value;
  try {
    const teams = v ? (JSON.parse(v) as { teams?: unknown }).teams : null;
    return teams && typeof teams === 'object' && !Array.isArray(teams)
      ? (teams as Record<string, Rollup>)
      : {};
  } catch {
    return {};
  }
}

function save(tx: Writer, teams: Record<string, Rollup>, payload: Record<string, unknown>, system = false) {
  let by: { kind: ActorKind; id: string } = { kind: 'system', id: 'fwd' };
  if (!system)
    try {
      by = ownerActor(tx);
    } catch {
      /* no Owner yet: fwd */
    }
  tx.run(
    `INSERT INTO settings(key, value, trust_tier, description, updated_by) VALUES (?, ?, 1, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1,
       updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    [
      ROLLUP_KEY,
      JSON.stringify({ teams }),
      'The morning brief: chiefs report up, the CEO writes one page',
      by.id,
    ],
  );
  const version = tx.get<{ version: number }>('SELECT version FROM settings WHERE key = ?', [
    ROLLUP_KEY,
  ])!.version;
  tx.appendEvent({
    type: 'system.config_changed',
    actor_kind: by.kind,
    actor_id: by.id,
    idempotency_key: `${ROLLUP_KEY}:${version}`,
    payload: { setting: ROLLUP_KEY, version, ...payload },
  });
}

/** Turn the morning brief on or off for a business, or move its times. Only the CEO's seat holds it. */
export function setRollup(w: Writer, team: string, role: string, change: unknown): { changed: boolean } {
  if (role !== 'ceo') throw new TeamError('INVALID', "The morning brief is the CEO's");
  if (!change || typeof change !== 'object' || Array.isArray(change))
    throw new TeamError('INVALID', 'Send one morning brief change');
  const c = change as Record<string, unknown>;
  if (!Object.keys(c).length || Object.keys(c).some((k) => !['on', 'chiefs_at', 'ceo_at'].includes(k)))
    throw new TeamError('INVALID', 'Send on, chiefs_at and ceo_at');
  if ('on' in c && typeof c.on !== 'boolean') throw new TeamError('INVALID', 'on is true or false');
  for (const k of ['chiefs_at', 'ceo_at'])
    if (k in c && (typeof c[k] !== 'string' || !TIME.test(c[k] as string)))
      throw new TeamError('INVALID', 'A morning brief time is HH:MM');
  return w.transaction((tx) => {
    const teams = readRollups(tx);
    const cur = teams[team];
    const next: Rollup = {
      on: typeof c.on === 'boolean' ? c.on : (cur?.on ?? true),
      chiefs_at: typeof c.chiefs_at === 'string' ? c.chiefs_at : (cur?.chiefs_at ?? '08:00'),
      ceo_at: typeof c.ceo_at === 'string' ? c.ceo_at : (cur?.ceo_at ?? '08:30'),
      day: cur?.day ?? null,
      reports: cur?.reports ?? {},
      brief: cur?.brief ?? null,
    };
    if (next.ceo_at <= next.chiefs_at)
      throw new TeamError('INVALID', 'The CEO writes the brief after the chiefs report');
    if (cur && JSON.stringify(cur) === JSON.stringify(next)) return { changed: false };
    save(tx, { ...teams, [team]: next }, { team });
    return { changed: true };
  });
}

/** The seats under a chief (any depth), by reporting line. */
function under(r: Reader, team: string, chief: string): string[] {
  const members = membershipView(r).teams.find((t) => t.key === team)?.members ?? [];
  const out: string[] = [];
  const walk = (boss: string, depth: number) => {
    if (depth > 10) return;
    for (const m of members)
      if (m.reports_to === boss && m.id !== chief && !out.includes(m.id)) {
        out.push(m.id);
        walk(m.id, depth + 1);
      }
  };
  walk(chief, 0);
  return out;
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const close = (w: Writer, t: OfficeTask | undefined, now: Date) => {
  if (t && !t.done && t.run?.status !== 'running')
    changeTask(w, t.team, t.role, { id: t.id, done: true }, () => now);
};

/**
 * Ask the chiefs at their time, then the CEO at its time (once no chief is still writing, or an hour on).
 * Answers the to-dos to run. The caller skips this while the kill switch or a pause is on, and runs them.
 */
export function startRollups(w: Writer, now: Date = new Date()): { started: string[]; failed: string[] } {
  const started: string[] = [];
  const failed: string[] = [];
  const { day, time } = localNow(now);
  const holders = readHolders(w);
  const agent = (team: string, role: string) => (holders[team]?.[role] ?? 'agent') === 'agent';
  for (const [team, roll] of Object.entries(readRollups(w))) {
    if (!roll?.on) continue;
    const mark = (patch: Partial<Rollup>) =>
      w.transaction((tx) => {
        const teams = readRollups(tx);
        if (teams[team])
          save(tx, { ...teams, [team]: { ...teams[team], ...patch } }, { team, ...patch }, true);
      });
    try {
      if (roll.day !== day && time >= roll.chiefs_at) {
        const tasks = readTasks(w);
        for (const id of [...Object.values(roll.reports ?? {}), roll.brief])
          close(
            w,
            tasks.find((t) => t.id === id),
            now,
          );
        const members = membershipView(w).teams.find((t) => t.key === team)?.members ?? [];
        const owned = new Set(
          Object.values(readFlowOwners(w))
            .filter((o) => o.team === team)
            .map((o) => o.role),
        );
        const reports: Record<string, string> = {};
        for (const chief of CHIEFS) {
          const m = members.find((x) => x.id === chief);
          if (!m || m.enabled === false || !agent(team, chief)) continue;
          const people = under(w, team, chief);
          if (!people.length && ![chief, ...people].some((r) => owned.has(r))) continue;
          const { task } = changeTask(w, team, chief, { name: REPORT_TASK, run: true }, () => now);
          if (task) {
            reports[chief] = task.id;
            started.push(task.id);
          }
        }
        mark({ day, reports, brief: null });
        continue;
      }
      if (roll.day === day && !roll.brief && time >= roll.ceo_at && agent(team, 'ceo')) {
        const tasks = readTasks(w);
        const writing = Object.values(roll.reports ?? {}).some(
          (id) => tasks.find((t) => t.id === id)?.run?.status === 'running',
        );
        if (writing && minutes(time) < minutes(roll.ceo_at) + WAIT_MIN) continue;
        const { task } = changeTask(w, team, 'ceo', { name: BRIEF_TASK, run: true }, () => now);
        if (task) {
          mark({ brief: task.id });
          started.push(task.id);
        }
      }
    } catch (e) {
      failed.push(`${team}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { started, failed };
}

/** What a chief's report or the CEO's brief reads, beside the usual briefing; null for any other to-do. */
export function rollupBriefing(
  d: { reader: Reader; repoRoot: string; fwHome: string },
  task: OfficeTask,
  now: Date = new Date(),
): Record<string, unknown> | null {
  const roll = readRollups(d.reader)[task.team];
  if (!roll) return null;
  const clip = (s: string | null | undefined) =>
    s && s.length > CLIP ? `${s.slice(0, CLIP)}…(cut)` : (s ?? null);
  const members = membershipView(d.reader).teams.find((t) => t.key === task.team)?.members ?? [];
  const who = (id: string) => {
    const m = members.find((x) => x.id === id);
    return m ? `${m.name} (${m.title})` : id;
  };
  if (roll.reports?.[task.role] === task.id) {
    const people = under(d.reader, task.team, task.role);
    const mine = new Set([task.role, ...people]);
    const since = new Date(now.getTime() - DAY_MS).toISOString();
    const owners = readFlowOwners(d.reader);
    return {
      your_department: {
        note: 'What your people did since yesterday, from FlowWeb records. Report what is done, what is stuck and what needs the Owner, and quote results rather than restating numbers you cannot see.',
        seats: people.map(who),
        results_since_yesterday: readTasks(d.reader)
          .filter((t) => mine.has(t.role) && t.team === task.team && t.id !== task.id)
          .filter((t) => t.run?.finished_at && t.run.finished_at >= since)
          .map((t) => ({
            seat: who(t.role),
            to_do: t.name,
            status: t.done ? 'done' : t.run?.status,
            result: clip(t.run?.result),
            error: t.run?.error ?? null,
          })),
        flows_you_own: supervisorView(d)
          .flows.filter((f) => owners[f.key]?.team === task.team && mine.has(owners[f.key]?.role ?? ''))
          .map((f) => ({
            name: f.name,
            on: f.enabled,
            state: f.state,
            why: f.reason,
            waiting_on_owner: f.open_asks,
          })),
      },
    };
  }
  if (roll.brief === task.id) {
    const tasks = readTasks(d.reader);
    return {
      chief_reports: {
        note: "Your chiefs' reports this morning. Write one page for the Owner: what got done, what is stuck, what needs them, in that order. Name the chief behind each point, and say which chief did not report.",
        reports: Object.entries(roll.reports ?? {}).map(([chief, id]) => {
          const t = tasks.find((x) => x.id === id);
          return {
            chief: who(chief),
            status: t?.run?.status ?? 'not run',
            report: clip(t?.run?.result) ?? t?.run?.error ?? 'No report.',
          };
        }),
      },
    };
  }
  return null;
}

/** After a run settles: a brief that was written marks the chiefs' reports it read as done. */
export function afterRollupRun(w: Writer, id: string, now: Date = new Date()): void {
  for (const roll of Object.values(readRollups(w))) {
    if (roll?.brief !== id) continue;
    const tasks = readTasks(w);
    if (tasks.find((t) => t.id === id)?.run?.status !== 'review') return;
    for (const r of Object.values(roll.reports ?? {}))
      close(
        w,
        tasks.find((t) => t.id === r),
        now,
      );
  }
}
