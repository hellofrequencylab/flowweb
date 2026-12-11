// FW-C-239: standing goals that move on the Owner's verdict. A seat holds a goal ("keep cutting signup
// drop-off"). Each pass is one to-do its agent runs (FW-C-231): it makes one proposal, and the proposal waits on
// the Owner. The Owner's Approve or Reject starts the next pass, and a rejection's reason is in that pass's
// briefing. A pass that finds nothing worth doing says so on its first line; three of those in a row (or failed
// passes) and the goal goes dormant, so it costs nothing until the Owner wakes it. Empty or failed passes wait a
// day before the next. Goals live in settings('office_goals') and ride POST /v1/team/{team}/{role} { goal }
// (team.edit, no schema change). A pass proposes; it never sends, posts, publishes or spends.
import type { ActorKind, Reader, Writer } from '@fw/eventlog';
import { ownerActor } from '@fw/ledger';
import { membershipView, TeamError } from '../team/index.ts';
import { readHolders } from './seats.ts';
import { changeTask, type OfficeTask, readTasks } from './tasks.ts';

export const GOALS_KEY = 'office_goals';
export const MAX_GOALS = 5;
export const DORMANT_AFTER = 3;
const MAX_GOAL = 300;
const MAX_REASON = 500;
const KEEP_VERDICTS = 10;
const RETRY_MS = 24 * 60 * 60_000;
const CLIP = 4_000;
/** A pass that found nothing worth doing starts result.md with this line. */
export const NOTHING = /^#*\s*nothing worth doing\b/i;

export interface GoalVerdict {
  pass: number;
  verdict: 'approved' | 'rejected';
  reason: string | null;
  at: string;
}

export interface Goal {
  id: string;
  team: string;
  role: string;
  goal: string;
  created_at: string;
  /** active: a pass runs or is due; waiting: a proposal waits on the Owner; dormant: nothing worth doing. */
  status: 'active' | 'waiting' | 'dormant' | 'stopped';
  pass: number;
  /** Empty or failed passes in a row. */
  empty: number;
  /** The current pass's to-do. */
  task: string | null;
  /** No pass starts before this. */
  next_at: string | null;
  verdicts: GoalVerdict[];
}

export function readGoals(r: Reader): Goal[] {
  const v = r.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [GOALS_KEY])?.value;
  try {
    const list = v ? (JSON.parse(v) as { goals?: unknown }).goals : [];
    return Array.isArray(list) ? (list.filter((g) => g && typeof g === 'object') as Goal[]) : [];
  } catch {
    return [];
  }
}

function save(tx: Writer, goals: Goal[], payload: Record<string, unknown>, system = false) {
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
    [GOALS_KEY, JSON.stringify({ goals }), 'Standing goals that move on the Owner verdict', by.id],
  );
  const version = tx.get<{ version: number }>('SELECT version FROM settings WHERE key = ?', [
    GOALS_KEY,
  ])!.version;
  tx.appendEvent({
    type: 'system.config_changed',
    actor_kind: by.kind,
    actor_id: by.id,
    idempotency_key: `${GOALS_KEY}:${version}`,
    payload: { setting: GOALS_KEY, version, ...payload },
  });
}

function patch(
  tx: Writer,
  id: string,
  next: Partial<Goal>,
  payload: Record<string, unknown>,
  system = false,
) {
  const goals = readGoals(tx);
  save(
    tx,
    goals.map((g) => (g.id === id ? { ...g, ...next } : g)),
    { goal: id, ...payload },
    system,
  );
}

const open = (g: Goal) => g.status !== 'stopped';

/**
 * One goal change on a seat:
 *   { goal }                                start a standing goal (the seat must be on and held by an agent)
 *   { id, verdict: 'approve'|'reject', reason? }   the Owner's verdict on the waiting proposal
 *   { id, stop: true } | { id, wake: true }       stop a goal, or wake a dormant or stopped one
 * Answers whether it changed; the daemon then starts any pass that is due.
 */
export function setGoal(
  w: Writer,
  team: string,
  role: string,
  change: unknown,
  now: () => Date = () => new Date(),
): { changed: boolean } {
  if (!change || typeof change !== 'object' || Array.isArray(change))
    throw new TeamError('INVALID', 'Send one goal change');
  const c = change as Record<string, unknown>;
  const member = membershipView(w)
    .teams.find((t) => t.key === team)
    ?.members.find((m) => m.id === role);
  if (!member) throw new TeamError('NOT_FOUND', 'Unknown team or role');
  const at = now().toISOString();
  if (!('id' in c)) {
    if (Object.keys(c).some((k) => k !== 'goal')) throw new TeamError('INVALID', 'Send the goal');
    const goal = typeof c.goal === 'string' ? c.goal.trim().replace(/\s+/g, ' ') : '';
    if (!goal || goal.length > MAX_GOAL)
      throw new TeamError('INVALID', `A goal is 1 to ${MAX_GOAL} characters`);
    if (member.enabled === false) throw new TeamError('INVALID', `${member.title} is not on`);
    if ((readHolders(w)[team]?.[role] ?? 'agent') !== 'agent')
      throw new TeamError('INVALID', `A person holds ${member.title}, so no agent can keep a goal`);
    const goals = readGoals(w);
    if (goals.some((g) => g.team === team && g.role === role && open(g)))
      throw new TeamError('INVALID', `${member.title} already keeps a goal: stop it first`);
    if (goals.filter((g) => g.team === team && open(g)).length >= MAX_GOALS)
      throw new TeamError('INVALID', `This business already keeps ${MAX_GOALS} goals: stop one first`);
    const g: Goal = {
      id: `g-${now().getTime().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      team,
      role,
      goal,
      created_at: at,
      status: 'active',
      pass: 0,
      empty: 0,
      task: null,
      next_at: null,
      verdicts: [],
    };
    w.transaction((tx) => save(tx, [...readGoals(tx), g], { team, role, started: g.id }));
    return { changed: true };
  }
  const g = readGoals(w).find((x) => x.id === c.id && x.team === team && x.role === role);
  if (!g) throw new TeamError('NOT_FOUND', 'Unknown goal');
  const keys = Object.keys(c).filter((k) => k !== 'id');
  if (keys.length === 1 && keys[0] === 'stop' && c.stop === true) {
    if (g.status === 'stopped') return { changed: false };
    w.transaction((tx) => patch(tx, g.id, { status: 'stopped', next_at: null }, { status: 'stopped' }));
    return { changed: true };
  }
  if (keys.length === 1 && keys[0] === 'wake' && c.wake === true) {
    if (g.status !== 'dormant' && g.status !== 'stopped') return { changed: false };
    const waiting = g.task ? readTasks(w).find((t) => t.id === g.task) : undefined;
    const still = waiting && !waiting.done && waiting.run?.status === 'review';
    w.transaction((tx) =>
      patch(
        tx,
        g.id,
        { status: still ? 'waiting' : 'active', empty: 0, next_at: null, task: still ? g.task : null },
        { status: 'woken' },
      ),
    );
    return { changed: true };
  }
  if (keys.every((k) => k === 'verdict' || k === 'reason') && keys.includes('verdict')) {
    if (c.verdict !== 'approve' && c.verdict !== 'reject')
      throw new TeamError('INVALID', 'A verdict is approve or reject');
    if (g.status !== 'waiting' || !g.task)
      throw new TeamError('INVALID', 'Nothing from this goal waits on you');
    const reason =
      typeof c.reason === 'string' && c.reason.trim() ? c.reason.trim().slice(0, MAX_REASON) : null;
    const verdict: GoalVerdict = {
      pass: g.pass,
      verdict: c.verdict === 'approve' ? 'approved' : 'rejected',
      reason,
      at,
    };
    w.transaction((tx) => {
      changeTask(tx, team, role, { id: g.task as string, done: true }, now);
      patch(
        tx,
        g.id,
        {
          status: 'active',
          task: null,
          next_at: null,
          verdicts: [...g.verdicts, verdict].slice(-KEEP_VERDICTS),
        },
        { verdict: verdict.verdict },
      );
    });
    return { changed: true };
  }
  throw new TeamError('INVALID', 'Send one goal change');
}

/** Active goals with no pass running get their next pass. Answers the to-dos to run now. */
export function advanceGoals(w: Writer, now: Date = new Date()): { started: string[] } {
  const started: string[] = [];
  const holders = readHolders(w);
  const tasks = readTasks(w);
  for (const g of readGoals(w)) {
    // The Owner closed the waiting proposal as a plain to-do: the goal moves on without a verdict.
    if (g.status === 'waiting' && g.task && (tasks.find((t) => t.id === g.task)?.done ?? true)) {
      w.transaction((tx) => patch(tx, g.id, { status: 'active', task: null }, { status: 'active' }, true));
      g.status = 'active';
      g.task = null;
    }
    if (g.status !== 'active' || g.task) continue;
    if (g.next_at && Date.parse(g.next_at) > now.getTime()) continue;
    if ((holders[g.team]?.[g.role] ?? 'agent') !== 'agent') continue;
    const name = `Goal: ${g.goal}`.slice(0, 200);
    w.transaction((tx) => {
      const { task } = changeTask(tx, g.team, g.role, { name, run: true }, () => now);
      if (!task) return;
      patch(tx, g.id, { task: task.id, pass: g.pass + 1, next_at: null }, { pass: g.pass + 1 }, true);
      started.push(task.id);
    });
  }
  return { started };
}

/**
 * After a pass settles. A proposal waits on the Owner. A pass that found nothing worth doing, or failed, is put
 * away, and the next waits a day; DORMANT_AFTER of those in a row and the goal sleeps.
 */
export function afterGoalRun(w: Writer, id: string, now: Date = new Date()): void {
  const g = readGoals(w).find((x) => x.task === id);
  if (!g) return;
  const t = readTasks(w).find((x) => x.id === id);
  const proposed = t?.run?.status === 'review' && !NOTHING.test((t.run.result ?? '').trimStart());
  w.transaction((tx) => {
    if (proposed) {
      patch(
        tx,
        g.id,
        { status: g.status === 'stopped' ? 'stopped' : 'waiting', empty: 0 },
        { status: 'waiting' },
        true,
      );
      return;
    }
    if (t && !t.done) changeTask(tx, g.team, g.role, { id, done: true }, () => now);
    const empty = g.empty + 1;
    patch(
      tx,
      g.id,
      {
        task: null,
        empty,
        status: g.status === 'stopped' ? 'stopped' : empty >= DORMANT_AFTER ? 'dormant' : 'active',
        next_at: new Date(now.getTime() + RETRY_MS).toISOString(),
      },
      { empty },
      true,
    );
  });
}

/** What a goal's pass reads, beside the usual briefing; null for any other to-do. */
export function goalBriefing(r: Reader, task: OfficeTask): Record<string, unknown> | null {
  const g = readGoals(r).find((x) => x.task === task.id);
  if (!g) return null;
  const tasks = readTasks(r);
  const last = tasks
    .filter(
      (t) =>
        t.team === g.team && t.role === g.role && t.id !== task.id && t.name === task.name && t.run?.result,
    )
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
  const result = last?.run?.result ?? null;
  return {
    standing_goal: {
      goal: g.goal,
      pass: g.pass,
      note: `You keep this goal for the Owner. Make one proposal that moves it forward, concrete enough to act on, in result.md. Build on what the Owner approved and fix what they rejected, using their reasons. If nothing is worth doing right now, start result.md with the line "Nothing worth doing" and say why in a sentence; after ${DORMANT_AFTER} of those the goal sleeps until the Owner wakes it. Do not repeat a rejected proposal.`,
      owner_verdicts: g.verdicts.map((v) => ({ pass: v.pass, verdict: v.verdict, reason: v.reason })),
      last_proposal: result && result.length > CLIP ? `${result.slice(0, CLIP)}…(cut)` : result,
    },
  };
}
