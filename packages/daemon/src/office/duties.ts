// FW-C-233: a seat's daily duty. A to-do happens once; a duty is the work a seat does every day on its own: the
// CMO's morning check of the marketing flows, the CFO's spend check, a usability seat's read of where people drop
// off. The Owner writes the duty (what to do, when, and notes the seat should keep in mind, such as the list of
// subscriptions), and each day at that time fwd hands the seat a to-do named after the duty and runs it once
// (office/run.ts), so its result waits on the Owner like any run. Duties live in settings('office_duties'), ride
// POST /v1/team/{team}/{role} { duty }, and need no schema change. A duty never sends, posts, publishes or spends:
// it only makes a to-do, and the run that does it writes a result and nothing else.
import type { ActorKind, Reader, Writer } from '@fw/eventlog';
import { ownerActor } from '@fw/ledger';
import { TeamError } from '../team/index.ts';
import { readHolders } from './seats.ts';
import { changeTask, readTasks } from './tasks.ts';

export const DUTIES_KEY = 'office_duties';
const MAX_NAME = 200;
export const MAX_NOTES = 4000;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** FW-C-279: the days of the week a duty may run on, Monday first. */
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export interface Duty {
  /** What the seat does each day, as the to-do's name. */
  name: string;
  /** Local time on the Owner's machine, HH:MM. */
  time: string;
  on: boolean;
  /** FW-C-279: the weekdays it runs on (a Friday scan, a Monday review), or null for every day. */
  days?: Weekday[] | null;
  /** What the seat should keep in mind (a list of subscriptions, which sites to read), or null. */
  notes: string | null;
  /** The local day (YYYY-MM-DD) the duty last made its to-do, and that to-do's id. */
  last_day: string | null;
  last_task: string | null;
}

export function readDuties(r: Reader): Record<string, Record<string, Duty>> {
  const v = r.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [DUTIES_KEY])?.value;
  try {
    const teams = v ? (JSON.parse(v) as { teams?: unknown }).teams : null;
    return teams && typeof teams === 'object' && !Array.isArray(teams)
      ? (teams as Record<string, Record<string, Duty>>)
      : {};
  } catch {
    return {};
  }
}

function save(
  tx: Writer,
  teams: Record<string, Record<string, Duty>>,
  payload: Record<string, unknown>,
  by: { kind: ActorKind; id: string },
) {
  tx.run(
    `INSERT INTO settings(key, value, trust_tier, description, updated_by) VALUES (?, ?, 1, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1,
       updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    [DUTIES_KEY, JSON.stringify({ teams }), 'The daily duty each Office seat does on its own', by.id],
  );
  const version = tx.get<{ version: number }>('SELECT version FROM settings WHERE key = ?', [
    DUTIES_KEY,
  ])!.version;
  tx.appendEvent({
    type: 'system.config_changed',
    actor_kind: by.kind,
    actor_id: by.id,
    idempotency_key: `${DUTIES_KEY}:${version}`,
    payload: { setting: DUTIES_KEY, version, ...payload },
  });
}

function owner(tx: Writer): { kind: ActorKind; id: string } {
  try {
    return ownerActor(tx);
  } catch {
    return { kind: 'system', id: 'fwd' };
  }
}

/**
 * Set, change or remove a seat's duty. A new duty needs a name and a time; it starts on unless { on: false }.
 * { remove: true } on its own removes it. Changing a duty never changes what the seat may do.
 */
export function setDuty(w: Writer, team: string, role: string, change: unknown): { changed: boolean } {
  if (!change || typeof change !== 'object' || Array.isArray(change))
    throw new TeamError('INVALID', 'Send one duty change');
  const c = change as Record<string, unknown>;
  const keys = Object.keys(c);
  if (!keys.length || keys.some((k) => !['name', 'time', 'on', 'days', 'notes', 'remove'].includes(k)))
    throw new TeamError('INVALID', "Send a duty's name, time, on and notes, its days, or remove");
  if ('remove' in c && (c.remove !== true || keys.length !== 1))
    throw new TeamError('INVALID', 'Remove a duty on its own');
  if ('name' in c && (typeof c.name !== 'string' || !c.name.trim() || c.name.trim().length > MAX_NAME))
    throw new TeamError('INVALID', `A duty needs a name of 1 to ${MAX_NAME} characters`);
  if ('time' in c && (typeof c.time !== 'string' || !TIME.test(c.time)))
    throw new TeamError('INVALID', 'A duty time is HH:MM');
  if ('on' in c && typeof c.on !== 'boolean') throw new TeamError('INVALID', 'on is true or false');
  const days = 'days' in c ? cleanDays(c.days) : undefined;
  if (days === false)
    throw new TeamError('INVALID', `Duty days are null (every day) or a list of ${WEEKDAYS.join(', ')}`);
  if ('notes' in c && c.notes !== null && (typeof c.notes !== 'string' || c.notes.length > MAX_NOTES))
    throw new TeamError('INVALID', `Duty notes are text of up to ${MAX_NOTES} characters`);
  return w.transaction((tx) => {
    const teams = readDuties(tx);
    const cur = teams[team]?.[role];
    const mine = { ...(teams[team] ?? {}) };
    if (c.remove === true) {
      if (!cur) return { changed: false };
      delete mine[role];
    } else {
      if (!cur && (!('name' in c) || !('time' in c)))
        throw new TeamError('INVALID', 'A new duty needs a name and a time');
      const notes =
        'notes' in c ? (typeof c.notes === 'string' && c.notes.trim() ? c.notes.trim() : null) : null;
      const nextDays = days !== undefined ? days : (cur?.days ?? null);
      const next: Duty = {
        name: typeof c.name === 'string' ? c.name.trim().replace(/\s+/g, ' ') : (cur as Duty).name,
        time: typeof c.time === 'string' ? c.time : (cur as Duty).time,
        on: typeof c.on === 'boolean' ? c.on : (cur?.on ?? true),
        notes: 'notes' in c ? notes : (cur?.notes ?? null),
        // A daily duty keeps no days key, so it reads as it always has.
        ...(nextDays ? { days: nextDays } : {}),
        last_day: cur?.last_day ?? null,
        last_task: cur?.last_task ?? null,
      };
      if (cur && JSON.stringify(cur) === JSON.stringify(next)) return { changed: false };
      mine[role] = next;
    }
    save(tx, { ...teams, [team]: mine }, { team, role }, owner(tx));
    return { changed: true };
  });
}

/** A duty's days: null (every day), the weekdays in week order, or false when they are not weekdays. Pure. */
export function cleanDays(v: unknown): Weekday[] | null | false {
  if (v === null) return null;
  if (!Array.isArray(v) || v.length === 0 || v.some((d) => !(WEEKDAYS as readonly unknown[]).includes(d)))
    return false;
  const set = new Set(v as Weekday[]);
  return set.size === WEEKDAYS.length ? null : WEEKDAYS.filter((d) => set.has(d));
}

/** The machine's local day of the week. */
export const weekdayOf = (now: Date): Weekday => WEEKDAYS[(now.getDay() + 6) % 7]!;

/** The machine's local day and time, which is when the Owner means "every day at 7:30". */
export function localNow(now: Date): { day: string; time: string } {
  const p = (n: number) => String(n).padStart(2, '0');
  return {
    day: `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`,
    time: `${p(now.getHours())}:${p(now.getMinutes())}`,
  };
}

/** The duties due now: on, held by an agent, on one of its days, past its time, and not yet done today. */
export function dutiesDue(r: Reader, now: Date): { team: string; role: string; duty: Duty }[] {
  const { day, time } = localNow(now);
  const holders = readHolders(r);
  const out: { team: string; role: string; duty: Duty }[] = [];
  for (const [team, roles] of Object.entries(readDuties(r)))
    for (const [role, duty] of Object.entries(roles ?? {}))
      if (
        duty?.on === true &&
        duty.time <= time &&
        duty.last_day !== day &&
        (!duty.days || duty.days.includes(weekdayOf(now))) &&
        (holders[team]?.[role] ?? 'agent') === 'agent'
      )
        out.push({ team, role, duty });
  return out;
}

/**
 * Hand each due duty to its seat as today's to-do, set to run. Yesterday's to-do from the same duty, if it is
 * still open, is marked done: today's result replaces it (its result stays on it). Answers the to-dos to run and
 * the duties that could not start, in words. The caller runs
 * them (runTask), which refuses in words if the kill switch or a pause stops it; the caller skips this while
 * either is on, so a duty missed for a pause is still made when it lifts, the same day.
 */
export function startDuties(w: Writer, now: Date = new Date()): { started: string[]; failed: string[] } {
  const started: string[] = [];
  const failed: string[] = [];
  const { day } = localNow(now);
  const mark = (team: string, role: string, task: string | null) =>
    w.transaction((tx) => {
      const teams = readDuties(tx);
      const cur = teams[team]?.[role];
      if (!cur) return;
      const mine = { ...teams[team], [role]: { ...cur, last_day: day, last_task: task ?? cur.last_task } };
      save(tx, { ...teams, [team]: mine }, { team, role, started: task }, { kind: 'system', id: 'fwd' });
    });
  for (const { team, role, duty } of dutiesDue(w, now)) {
    try {
      const prev = duty.last_task ? readTasks(w).find((t) => t.id === duty.last_task) : undefined;
      if (prev && !prev.done && prev.run?.status !== 'running')
        changeTask(w, prev.team, prev.role, { id: prev.id, done: true }, () => now);
      const { task } = changeTask(w, team, role, { name: duty.name, run: true }, () => now);
      mark(team, role, task?.id ?? null);
      if (task) started.push(task.id);
    } catch (e) {
      // A full to-do list, say. It is tried again tomorrow, and the caller logs why it did not start today.
      failed.push(`${team}/${role}: ${e instanceof Error ? e.message : String(e)}`);
      try {
        mark(team, role, null);
      } catch {
        /* the store is gone (fwd stopping) */
      }
    }
  }
  return { started, failed };
}
