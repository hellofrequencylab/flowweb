// Probe for FW-C-236 (the CEO hands out work and reviews it): `pnpm probe office/dispatch`. Tier 0.
// probe-timeout-s: 180
// Surfaces: packages/daemon/src/office/jobs.ts and the Office run (packages/daemon/src/office/run.ts) on a fresh
// FW_HOME, with a stand-in vendor adapter that writes result.md (and, for a review, send_back.json). No network,
// no real model. fwd keeps jobs in settings('office_jobs') and rides POST /v1/team/{team}/ceo { dispatch }.
//
// Proves, in order:
//   1. Only the CEO hands out work, one to five parts, to seats that are on and held by an agent, at most three
//      open jobs per business; anything else is refused in words.
//   2. Every part runs; once all are back the CEO's review runs with every part's result; one send-back reruns only
//      the named part with the CEO's note; the second review cannot send back; the Owner gets one answer, and the
//      parts it read are done.
//   3. With a person in the CEO seat the parts wait on the Owner as they are, with no review.
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openStore } from '../../packages/eventlog/src/index.ts';
import { afterEach, expect, test } from 'vitest';
import { ensureFwHome } from '../../packages/daemon/src/index.ts';
import { officeView } from '../../packages/daemon/src/office/index.ts';
import { advanceJobs, dispatch, readJobs } from '../../packages/daemon/src/office/jobs.ts';
import { runTask } from '../../packages/daemon/src/office/run.ts';
import { setHolder } from '../../packages/daemon/src/office/seats.ts';
import { readTasks } from '../../packages/daemon/src/office/tasks.ts';
import { setTeamMember } from '../../packages/daemon/src/team/index.ts';

const repoRoot = resolve(import.meta.dirname, '../..');
const tempHome = () => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'fw-probe-dispatch-')));
  return { path, cleanup: () => rmSync(path, { recursive: true, force: true }) };
};
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.shift()?.();
});

function home() {
  const h = tempHome();
  cleanups.push(h.cleanup);
  ensureFwHome(h.path);
  const store = openStore({ path: join(h.path, 'db', 'fw.sqlite'), lockPath: join(h.path, 'fwd.lock') });
  cleanups.unshift(() => store.close());
  const w = store.writer!;
  setTeamMember(w, 'main', 'cmo', { enabled: true });
  setTeamMember(w, 'main', 'writer', { title: 'Writer', enabled: true, reports_to: 'cmo' });
  setTeamMember(w, 'main', 'scout', { title: 'Scout', enabled: true, reports_to: 'cmo' });
  return { path: h.path, w };
}

/** A stand-in agent: each run gets the next script entry by seat; it may also write send_back.json. */
function agent(
  script: (seen: Record<string, unknown>, task: { to_do: string }) => { result: string; back?: unknown },
) {
  const briefings: Record<string, unknown>[] = [];
  const factory = (() => ({
    start: (input: { workspace: { path: string } }) => {
      const dir = input.workspace.path;
      const seen = JSON.parse(readFileSync(join(dir, 'briefing.json'), 'utf8'));
      briefings.push(seen);
      const out = script(seen, JSON.parse(readFileSync(join(dir, 'task.json'), 'utf8')));
      writeFileSync(join(dir, 'result.md'), out.result);
      if (out.back) writeFileSync(join(dir, 'send_back.json'), JSON.stringify(out.back));
      return {
        events: (async function* () {})(),
        result: Promise.resolve({ status: 'completed', turns: 1, cost: { usd: 0 } }),
      };
    },
  })) as never;
  return { factory, briefings };
}

const settle = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
};

test('only the CEO hands out work, to seats that are on and held by an agent, a few jobs at a time', () => {
  const { w } = home();
  const work = [{ role: 'writer', task: 'Draft the winter post' }];
  expect(() => dispatch(w, 'main', 'cmo', { direction: 'x', work })).toThrow(/Only the CEO/);
  expect(() => dispatch(w, 'main', 'ceo', { direction: '', work })).toThrow(/direction/);
  expect(() => dispatch(w, 'main', 'ceo', { direction: 'x', work: [] })).toThrow(/1 to 5/);
  expect(() => dispatch(w, 'main', 'ceo', { direction: 'x', work: [{ role: 'ceo', task: 'y' }] })).toThrow(
    /other than/,
  );
  expect(() => dispatch(w, 'main', 'ceo', { direction: 'x', work: [{ role: 'nobody', task: 'y' }] })).toThrow(
    /on, other/,
  );
  setHolder(w, 'main', 'scout', 'person');
  expect(() => dispatch(w, 'main', 'ceo', { direction: 'x', work: [{ role: 'scout', task: 'y' }] })).toThrow(
    /person holds Scout/,
  );
  for (let i = 0; i < 3; i++)
    expect(dispatch(w, 'main', 'ceo', { direction: `Job ${i}`, work }).started).toHaveLength(1);
  expect(() => dispatch(w, 'main', 'ceo', { direction: 'One more', work })).toThrow(/3 jobs open/);
});

test('the parts run, the CEO reviews them all, sends one back once, and the Owner gets one answer', async () => {
  const { path, w } = home();
  let reviews = 0;
  const { factory, briefings } = agent((seen, task) => {
    if (task.to_do.startsWith('Review:')) {
      reviews++;
      return reviews === 1
        ? {
            result: 'The scout list is thin; sent back.',
            back: [{ role: 'scout', note: 'Find five, not two.' }],
          }
        : { result: 'Here is the winter plan: post drafted, five venues found.' };
    }
    const note = (seen.from_the_ceo as { sent_back_with_note: string | null }).sent_back_with_note;
    return { result: `${task.to_do}: done${note ? ` (${note})` : ''}.` };
  });
  const d = { writer: w, repoRoot, fwHome: path, env: {}, keychain: false, adapterFactory: factory };
  const { started } = dispatch(w, 'main', 'ceo', {
    direction: 'Plan the winter push',
    work: [
      { role: 'writer', task: 'Draft the winter post' },
      { role: 'scout', task: 'Find venues for winter' },
    ],
  });
  expect(started).toHaveLength(2);
  expect(advanceJobs(w).started).toEqual([]);
  for (const id of started) await runTask(d, id);
  await settle(() => readJobs(w)[0]?.status === 'answered');

  const job = readJobs(w)[0]!;
  expect(job).toMatchObject({ status: 'answered', sent_back: true });
  expect(job.parts.find((p) => p.role === 'scout')?.note).toBe('Find five, not two.');
  expect(reviews).toBe(2);
  // The second review saw the redone part, and was told it cannot send back again.
  const last = briefings.at(-1)!.work_for_review as {
    note: string;
    parts: { seat_id: string; result: string }[];
  };
  expect(last.note).toMatch(/already sent work back once/);
  expect(last.parts.find((p) => p.seat_id === 'scout')?.result).toBe(
    'Find venues for winter: done (Find five, not two.).',
  );
  const tasks = readTasks(w);
  for (const p of job.parts) expect(tasks.find((t) => t.id === p.task)?.done).toBe(true);
  const answer = tasks.find((t) => t.id === job.review)!;
  expect(answer).toMatchObject({ role: 'ceo', done: false, run: { status: 'review' } });
  expect(answer.run?.result).toMatch(/winter plan/);
  const shown = officeView({ reader: w, repoRoot, fwHome: path }).buildings[0]!.jobs!;
  expect(shown).toEqual([
    expect.objectContaining({
      direction: 'Plan the winter push',
      status: 'answered',
      parts: [
        expect.objectContaining({ role: 'writer', status: 'done' }),
        expect.objectContaining({ role: 'scout', status: 'done' }),
      ],
    }),
  ]);
});

test('a CEO seat a person holds gets the parts as they are, with no review', async () => {
  const { path, w } = home();
  const { factory } = agent((_s, task) => ({ result: `${task.to_do}: done.` }));
  setHolder(w, 'main', 'ceo', 'person');
  const { started } = dispatch(w, 'main', 'ceo', {
    direction: 'Draft it',
    work: [{ role: 'writer', task: 'Draft the winter post' }],
  });
  await runTask(
    { writer: w, repoRoot, fwHome: path, env: {}, keychain: false, adapterFactory: factory },
    started[0]!,
  );
  expect(readJobs(w)[0]).toMatchObject({ status: 'answered', review: null });
  expect(readTasks(w).find((t) => t.id === started[0])?.run?.status).toBe('review');
});
