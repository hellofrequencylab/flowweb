// FW-C-236: the CEO hands out work and reviews it before the Owner sees it. A job is one direction split into
// to-dos for named seats (at most five). Each seat's agent does its part (FW-C-231); when every part has finished,
// failed or stopped, the CEO gets "Review: <direction>" and its run reads every part's result and writes the Owner
// one combined answer. Once per job the CEO may send weak parts back with a note (send_back.json beside its
// result); those seats do them again and the CEO reviews again, without a second send-back. The parts the CEO
// read are marked done when its answer is written, so the Owner reads the answer, with every part kept on the job.
// Only the CEO's seat hands out work, so seats never fan out. Jobs live in settings('office_jobs') and ride
// POST /v1/team/{team}/ceo { dispatch } (team.edit, no schema change). Nothing sends, posts, publishes or spends.
import type { ActorKind, Reader, Writer } from '@fw/eventlog';
import { ownerActor } from '@fw/ledger';
import { membershipView, TeamError } from '../team/index.ts';
import { RUN_STALE_MS } from './run.ts';
import { readHolders } from './seats.ts';
import { changeTask, type OfficeTask, readTasks } from './tasks.ts';

export const JOBS_KEY = 'office_jobs';
export const MAX_PARTS = 5;
export const MAX_OPEN = 3;
const MAX_DIRECTION = 500;
const MAX_NOTE = 500;
const KEEP = 50;
const CLIP = 4_000;

export interface JobPart {
  role: string;
  task: string;
  /** The CEO's note when it sent this part back. */
  note: string | null;
}

export interface Job {
  id: string;
  team: string;
  direction: string;
  created_at: string;
  parts: JobPart[];
  /** The CEO's review to-do, while it reviews and once it has answered. */
  review: string | null;
  sent_back: boolean;
  /** working: the seats are on it; reviewing: the CEO is; answered: the answer waits on the Owner. */
  status: 'working' | 'reviewing' | 'answered' | 'failed';
}

export function readJobs(r: Reader): Job[] {
  const v = r.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [JOBS_KEY])?.value;
  try {
    const list = v ? (JSON.parse(v) as { jobs?: unknown }).jobs : [];
    return Array.isArray(list) ? (list.filter((j) => j && typeof j === 'object') as Job[]) : [];
  } catch {
    return [];
  }
}

function save(tx: Writer, jobs: Job[], payload: Record<string, unknown>, system = false) {
  let by: { kind: ActorKind; id: string } = { kind: 'system', id: 'fwd' };
  if (!system)
    try {
      by = ownerActor(tx);
    } catch {
      /* no Owner yet: fwd */
    }
  // Finished jobs beyond the newest KEEP are dropped; open ones never are.
  const open = jobs.filter((j) => j.status === 'working' || j.status === 'reviewing');
  const kept = [...open, ...jobs.filter((j) => !open.includes(j)).slice(-KEEP)].sort((a, b) =>
    a.created_at.localeCompare(b.created_at),
  );
  tx.run(
    `INSERT INTO settings(key, value, trust_tier, description, updated_by) VALUES (?, ?, 1, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1,
       updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    [JOBS_KEY, JSON.stringify({ jobs: kept }), 'Work the CEO handed out and reviews', by.id],
  );
  const version = tx.get<{ version: number }>('SELECT version FROM settings WHERE key = ?', [
    JOBS_KEY,
  ])!.version;
  tx.appendEvent({
    type: 'system.config_changed',
    actor_kind: by.kind,
    actor_id: by.id,
    idempotency_key: `${JOBS_KEY}:${version}`,
    payload: { setting: JOBS_KEY, version, ...payload },
  });
}

const settled = (t: OfficeTask | undefined, now: Date) =>
  !t || t.done || t.run?.status !== 'running' || now.getTime() - Date.parse(t.run.started_at) > RUN_STALE_MS;

/**
 * The CEO hands a direction to seats: { direction, work: [{ role, task }] }. Every seat must be on, held by an
 * agent and not the CEO. Answers the to-dos to run now.
 */
export function dispatch(
  w: Writer,
  team: string,
  role: string,
  change: unknown,
  now: () => Date = () => new Date(),
): { changed: boolean; started: string[] } {
  if (role !== 'ceo') throw new TeamError('INVALID', 'Only the CEO hands out work');
  if (!change || typeof change !== 'object' || Array.isArray(change))
    throw new TeamError('INVALID', 'Send a direction and the work');
  const c = change as Record<string, unknown>;
  if (Object.keys(c).some((k) => k !== 'direction' && k !== 'work'))
    throw new TeamError('INVALID', 'Send a direction and the work');
  const direction = typeof c.direction === 'string' ? c.direction.trim().replace(/\s+/g, ' ') : '';
  if (!direction || direction.length > MAX_DIRECTION)
    throw new TeamError('INVALID', `A direction is 1 to ${MAX_DIRECTION} characters`);
  if (!Array.isArray(c.work) || !c.work.length || c.work.length > MAX_PARTS)
    throw new TeamError('INVALID', `Hand out 1 to ${MAX_PARTS} pieces of work`);
  const members = membershipView(w).teams.find((t) => t.key === team)?.members;
  if (!members) throw new TeamError('NOT_FOUND', 'Unknown team or role');
  const holders = readHolders(w)[team] ?? {};
  const work = c.work.map((x) => {
    const p = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const seat = members.find((m) => m.id === p.role);
    if (!seat || seat.id === 'ceo' || seat.enabled === false)
      throw new TeamError('INVALID', 'Hand work to a seat that is on, other than the CEO');
    if ((holders[seat.id] ?? 'agent') !== 'agent')
      throw new TeamError('INVALID', `A person holds ${seat.title}, so no agent can do that part`);
    if (typeof p.task !== 'string' || !p.task.trim())
      throw new TeamError('INVALID', 'Each part needs a to-do');
    return { role: seat.id, task: p.task };
  });
  if (
    readJobs(w).filter((j) => j.team === team && (j.status === 'working' || j.status === 'reviewing'))
      .length >= MAX_OPEN
  )
    throw new TeamError('INVALID', `The CEO already has ${MAX_OPEN} jobs open: let one finish first`);
  return w.transaction((tx) => {
    const parts: JobPart[] = work.map((p) => {
      const { task } = changeTask(tx, team, p.role, { name: p.task, run: true }, now);
      return { role: p.role, task: (task as OfficeTask).id, note: null };
    });
    const job: Job = {
      id: `j-${now().getTime().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      team,
      direction,
      created_at: now().toISOString(),
      parts,
      review: null,
      sent_back: false,
      status: 'working',
    };
    save(tx, [...readJobs(tx), job], { team, job: job.id });
    return { changed: true, started: parts.map((p) => p.task) };
  });
}

/** Jobs whose parts have all finished get the CEO's review. Answers the review to-dos to run. */
export function advanceJobs(w: Writer, now: Date = new Date()): { started: string[] } {
  const started: string[] = [];
  const jobs = readJobs(w);
  const tasks = readTasks(w);
  for (const job of jobs) {
    if (job.status !== 'working') continue;
    if (
      !job.parts.every((p) =>
        settled(
          tasks.find((t) => t.id === p.task),
          now,
        ),
      )
    )
      continue;
    if ((readHolders(w)[job.team]?.ceo ?? 'agent') !== 'agent') {
      // A person holds the CEO's seat: the parts wait on the Owner as they are.
      update(w, job.id, { status: 'answered' });
      continue;
    }
    const name = `Review: ${job.direction}`.slice(0, 200);
    const { task } = changeTask(w, job.team, 'ceo', { name, run: true }, () => now);
    if (task) {
      update(w, job.id, { status: 'reviewing', review: task.id });
      started.push(task.id);
    }
  }
  return { started };
}

function update(w: Writer, id: string, patch: Partial<Job>) {
  w.transaction((tx) => {
    const jobs = readJobs(tx);
    const at = jobs.findIndex((j) => j.id === id);
    if (at < 0) return;
    const next = jobs.map((j, i) => (i === at ? { ...j, ...patch } : j));
    save(tx, next, { job: id, ...('status' in patch ? { status: patch.status } : {}) }, true);
  });
}

/** Is this to-do a job's review (it may write send_back.json)? */
export const isJobReview = (r: Reader, id: string) => readJobs(r).some((j) => j.review === id);

/** What a part or a review reads, beside the usual briefing; null for any other to-do. */
export function jobBriefing(r: Reader, task: OfficeTask): Record<string, unknown> | null {
  const job = readJobs(r).find((j) => j.review === task.id || j.parts.some((p) => p.task === task.id));
  if (!job) return null;
  const members = membershipView(r).teams.find((t) => t.key === job.team)?.members ?? [];
  const who = (id: string) => {
    const m = members.find((x) => x.id === id);
    return m ? `${m.name} (${m.title})` : id;
  };
  if (job.review !== task.id) {
    const part = job.parts.find((p) => p.task === task.id);
    return {
      from_the_ceo: {
        direction: job.direction,
        others_on_it: job.parts
          .filter((p) => p.task !== task.id)
          .map((p) => ({ seat: who(p.role), to_do: p.task })),
        sent_back_with_note: part?.note ?? null,
      },
    };
  }
  const tasks = readTasks(r);
  const clip = (s: string | null | undefined) =>
    s && s.length > CLIP ? `${s.slice(0, CLIP)}…(cut)` : (s ?? null);
  return {
    work_for_review: {
      note: `You handed this work out. Read every part, then write the Owner one answer to the direction in result.md: lead with the answer, then each seat's part in a line or two, naming the seat. Quote parts rather than restating numbers you cannot see, and say plainly which part failed or is weak.${
        job.sent_back
          ? ' You already sent work back once, so answer with what you have.'
          : ' If a part is too weak to use, you may send it back once: write send_back.json as [{"role": "<seat id>", "note": "<what to fix>"}] and still write result.md saying what you sent back and why.'
      }`,
      direction: job.direction,
      parts: job.parts.map((p) => {
        const t = tasks.find((x) => x.id === p.task);
        return {
          seat_id: p.role,
          seat: who(p.role),
          to_do: t?.name ?? null,
          status: t?.run?.status ?? 'not run',
          result: clip(t?.run?.result),
          error: t?.run?.error ?? null,
        };
      }),
    },
  };
}

/**
 * After a run settles. A part: nothing here (advanceJobs picks it up). A review: with a valid send-back, those
 * parts run again and the job goes back to working; otherwise the answer waits on the Owner and the parts it read
 * are done. Answers the to-dos to run now.
 */
export function afterJobRun(w: Writer, id: string, sendBack: unknown, now: Date = new Date()): string[] {
  const job = readJobs(w).find((j) => j.review === id);
  if (!job) return [];
  const tasks = readTasks(w);
  const review = tasks.find((t) => t.id === id);
  if (review?.run?.status !== 'review') {
    update(w, job.id, { status: 'failed' });
    return [];
  }
  const asks = Array.isArray(sendBack) && !job.sent_back ? sendBack.slice(0, MAX_PARTS) : [];
  const back = new Map<string, string>();
  for (const a of asks) {
    const x = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
    if (typeof x.role === 'string' && job.parts.some((p) => p.role === x.role) && typeof x.note === 'string')
      back.set(x.role, x.note.trim().slice(0, MAX_NOTE));
  }
  if (back.size) {
    const again: string[] = [];
    const parts = job.parts.map((p) => {
      if (!back.has(p.role)) return p;
      const t = tasks.find((x) => x.id === p.task);
      if (t && t.run?.status !== 'running') {
        changeTask(w, t.team, t.role, { id: t.id, done: false, run: true }, () => now);
        again.push(t.id);
      }
      return { ...p, note: back.get(p.role) ?? null };
    });
    if (again.length) {
      // The first review is superseded by the next one; its words stay on it.
      changeTask(w, job.team, 'ceo', { id, done: true }, () => now);
      update(w, job.id, { parts, review: null, sent_back: true, status: 'working' });
      return again;
    }
  }
  for (const p of job.parts) {
    const t = tasks.find((x) => x.id === p.task);
    if (t && !t.done && t.run?.status !== 'running')
      changeTask(w, t.team, t.role, { id: t.id, done: true }, () => now);
  }
  update(w, job.id, { status: 'answered' });
  return [];
}
