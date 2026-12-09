// FW-C-228: to-dos in the Office. A task is one piece of work the Owner (or the Leadership direction box) hands
// to a seat on a team: a name, the role that holds it, an optional due date, and whether it is done. Tasks live in
// settings('office_tasks'), like the team's own settings, so no schema change; every change appends a
// system.config_changed event. They ride POST /v1/team/{team}/{role} { task }, so flowweb.app needs no new
// request kind. FW-C-231: a to-do can also be run: { run: true } asks the seat's agent to do it once on this
// machine (office/run.ts). The run's state rides on the task: running, then review (its result waits on the
// Owner) or failed. A run only writes its result here; it never sends, posts, publishes or spends.
import type { ActorKind, Reader, Writer } from '@fw/eventlog';
import { ownerActor } from '@fw/ledger';
import { TeamError } from '../team/index.ts';

export const TASKS_KEY = 'office_tasks';
const MAX_TASKS = 500;
const MAX_NAME = 200;
const ID = /^t-[a-z0-9]{6,24}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface OfficeTask {
  id: string;
  team: string;
  role: string;
  name: string;
  due: string | null;
  done: boolean;
  created_at: string;
  done_at: string | null;
  /** FW-C-231: the last time the seat's agent ran it, if it did. */
  run?: TaskRun | null;
}

export interface TaskRun {
  status: 'running' | 'review' | 'failed';
  started_at: string;
  finished_at: string | null;
  /** What the agent wrote, for the Owner to read (review). */
  result: string | null;
  /** Why it did not finish, in words (failed). */
  error: string | null;
}

export const MAX_RESULT = 12_000;

/** What a change may carry: a new task (name), or an edit to one (id). */
export interface TaskChange {
  id?: unknown;
  name?: unknown;
  due?: unknown;
  done?: unknown;
  remove?: unknown;
  run?: unknown;
}

export function readTasks(r: Reader): OfficeTask[] {
  const v = r.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [TASKS_KEY])?.value;
  try {
    const list = v ? (JSON.parse(v) as { tasks?: unknown }).tasks : [];
    return Array.isArray(list) ? (list.filter((t) => t && typeof t === 'object') as OfficeTask[]) : [];
  } catch {
    return [];
  }
}

const cleanName = (v: unknown) => {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > MAX_NAME)
    throw new TeamError('INVALID', `A to-do needs a name of 1 to ${MAX_NAME} characters`);
  return v.trim().replace(/\s+/g, ' ');
};
const cleanDue = (v: unknown) => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' || !DAY.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)))
    throw new TeamError('INVALID', 'A due date is YYYY-MM-DD');
  return v;
};

/**
 * Add, edit, reassign (send it to this team and role), finish, reopen or remove one task.
 * `role` is the seat the change is sent to: a new task is held by it, an edit moves the task to it.
 */
export function changeTask(
  w: Writer,
  team: string,
  role: string,
  change: TaskChange,
  now: () => Date = () => new Date(),
): { changed: boolean; task: OfficeTask | null } {
  if (!change || typeof change !== 'object' || Array.isArray(change))
    throw new TeamError('INVALID', 'Send one to-do change');
  const keys = Object.keys(change);
  if (keys.some((k) => !['id', 'name', 'due', 'done', 'remove', 'run'].includes(k)))
    throw new TeamError('INVALID', 'Send a supported to-do change');
  if (change.run !== undefined && change.run !== true) throw new TeamError('INVALID', 'run is true');
  const start = (): TaskRun => ({
    status: 'running',
    started_at: now().toISOString(),
    finished_at: null,
    result: null,
    error: null,
  });
  return w.transaction((tx) => {
    const tasks = readTasks(tx);
    const stamp = now().toISOString();
    let task: OfficeTask | null = null;
    let next: OfficeTask[];
    if (change.id === undefined) {
      if (change.remove !== undefined || change.done !== undefined)
        throw new TeamError('INVALID', 'Name the to-do to change');
      if (tasks.length >= MAX_TASKS)
        throw new TeamError('INVALID', 'The to-do list is full: finish or remove some');
      task = {
        id: `t-${now().getTime().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
        team,
        role,
        name: cleanName(change.name),
        due: cleanDue(change.due),
        done: false,
        created_at: stamp,
        done_at: null,
        ...(change.run === true ? { run: start() } : {}),
      };
      next = [...tasks, task];
    } else {
      if (typeof change.id !== 'string' || !ID.test(change.id))
        throw new TeamError('INVALID', 'Unknown to-do');
      const at = tasks.findIndex((t) => t.id === change.id);
      if (at < 0) throw new TeamError('NOT_FOUND', 'Unknown to-do');
      if (change.remove === true) {
        if (keys.length !== 2) throw new TeamError('INVALID', 'Remove a to-do on its own');
        if (tasks[at]?.run?.status === 'running')
          throw new TeamError('INVALID', 'This to-do is running: wait for it to finish first');
        next = tasks.filter((_, i) => i !== at);
      } else {
        const cur = tasks[at] as OfficeTask;
        if (change.done !== undefined && typeof change.done !== 'boolean')
          throw new TeamError('INVALID', 'done is true or false');
        const done = typeof change.done === 'boolean' ? change.done : cur.done;
        if (change.run === true && done) throw new TeamError('INVALID', 'Reopen the to-do before running it');
        if (change.run === true && cur.run?.status === 'running')
          throw new TeamError('INVALID', 'This to-do is already running');
        task = {
          ...cur,
          team,
          role,
          name: change.name === undefined ? cur.name : cleanName(change.name),
          due: change.due === undefined ? cur.due : cleanDue(change.due),
          done,
          done_at: done ? (cur.done ? cur.done_at : stamp) : null,
          ...(change.run === true ? { run: start() } : {}),
        };
        if (JSON.stringify(task) === JSON.stringify(cur)) return { changed: false, task: cur };
        next = tasks.map((t, i) => (i === at ? (task as OfficeTask) : t));
      }
    }
    let by: { kind: ActorKind; id: string };
    try {
      by = ownerActor(tx);
    } catch {
      by = { kind: 'system', id: 'fwd' };
    }
    tx.run(
      `INSERT INTO settings(key, value, trust_tier, description, updated_by) VALUES (?, ?, 1, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1,
         updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      [TASKS_KEY, JSON.stringify({ tasks: next }), "The Owner's to-dos in the Office", by.id],
    );
    const version = tx.get<{ version: number }>('SELECT version FROM settings WHERE key = ?', [
      TASKS_KEY,
    ])!.version;
    tx.appendEvent({
      type: 'system.config_changed',
      actor_kind: by.kind,
      actor_id: by.id,
      idempotency_key: `${TASKS_KEY}:${version}`,
      payload: { setting: TASKS_KEY, version, team, role, task: String(change.id ?? task?.id ?? '') },
    });
    return { changed: true, task };
  });
}

/** FW-C-231: a run ends: its result waits on the Owner, or it failed with a reason. No-op when it is not running. */
export function settleRun(
  w: Writer,
  id: string,
  outcome: { result: string } | { error: string },
  now: () => Date = () => new Date(),
): { changed: boolean } {
  return w.transaction((tx) => {
    const tasks = readTasks(tx);
    const at = tasks.findIndex((t) => t.id === id);
    const cur = tasks[at];
    if (!cur || cur.run?.status !== 'running') return { changed: false };
    const run: TaskRun = {
      ...cur.run,
      status: 'result' in outcome ? 'review' : 'failed',
      finished_at: now().toISOString(),
      result: 'result' in outcome ? outcome.result.slice(0, MAX_RESULT) : null,
      error: 'error' in outcome ? outcome.error.slice(0, 300) : null,
    };
    const next = tasks.map((t, i) => (i === at ? { ...cur, run } : t));
    tx.run(
      `INSERT INTO settings(key, value, trust_tier, description, updated_by) VALUES (?, ?, 1, ?, 'fwd')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1,
         updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      [TASKS_KEY, JSON.stringify({ tasks: next }), "The Owner's to-dos in the Office"],
    );
    const version = tx.get<{ version: number }>('SELECT version FROM settings WHERE key = ?', [
      TASKS_KEY,
    ])!.version;
    tx.appendEvent({
      type: 'system.config_changed',
      actor_kind: 'system',
      actor_id: 'fwd',
      idempotency_key: `${TASKS_KEY}:${version}`,
      payload: { setting: TASKS_KEY, version, task: id, run: run.status },
    });
    return { changed: true };
  });
}
