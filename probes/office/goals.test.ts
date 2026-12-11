// Probe for FW-C-239 (standing goals that move on the Owner's verdict): `pnpm probe office/goals`. Tier 0.
// probe-timeout-s: 180
// Surfaces: packages/daemon/src/office/goals.ts and the Office run (packages/daemon/src/office/run.ts) on a fresh
// FW_HOME, with a stand-in vendor adapter that writes result.md. No network, no real model. fwd keeps goals in
// settings('office_goals') and rides POST /v1/team/{team}/{role} { goal }.
//
// Proves, in order:
//   1. A goal needs a seat that is on and held by an agent, one per seat; a verdict needs a waiting proposal.
//   2. Each pass waits on the Owner; the Owner's reject starts the next pass with the reason and the last proposal
//      in its briefing; the Office shows the waiting proposal.
//   3. Three "nothing worth doing" passes, each a day apart, put the goal to sleep; waking resets it; a stopped goal
//      starts nothing.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { openStore } from '../../packages/eventlog/src/index.ts';
import { afterEach, expect, test } from 'vitest';
import { ensureFwHome } from '../../packages/daemon/src/index.ts';
import { advanceGoals, readGoals, setGoal } from '../../packages/daemon/src/office/goals.ts';
import { officeView } from '../../packages/daemon/src/office/index.ts';
import { runTask } from '../../packages/daemon/src/office/run.ts';
import { setHolder } from '../../packages/daemon/src/office/seats.ts';
import { readTasks } from '../../packages/daemon/src/office/tasks.ts';
import { setTeamMember } from '../../packages/daemon/src/team/index.ts';

const repoRoot = resolve(import.meta.dirname, '../..');
const tempHome = () => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'fw-probe-goals-')));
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
  setTeamMember(w, 'main', 'analyst', { title: 'Usability analyst', enabled: true, reports_to: 'cmo' });
  setTeamMember(w, 'main', 'scout', { title: 'Scout', enabled: true, reports_to: 'cmo' });
  return { path: h.path, w };
}

/** A stand-in agent: writes what the script answers, and keeps every briefing it read. */
function agent(script: (seen: Record<string, unknown>) => string) {
  const briefings: Record<string, unknown>[] = [];
  const factory = (() => ({
    start: (input: { workspace: { path: string } }) => {
      const dir = input.workspace.path;
      const seen = JSON.parse(readFileSync(join(dir, 'briefing.json'), 'utf8'));
      briefings.push(seen);
      writeFileSync(join(dir, 'result.md'), script(seen));
      return {
        events: (async function* () {})(),
        result: Promise.resolve({ status: 'completed', turns: 1, cost: { usd: 0 } }),
      };
    },
  })) as never;
  return { factory, briefings };
}

const goalOf = (w: Parameters<typeof readGoals>[0]) => readGoals(w)[0]!;

test('a goal needs a seat that is on and held by an agent, one per seat, a few per business', () => {
  const { w } = home();
  expect(() => setGoal(w, 'main', 'analyst', { goal: '' })).toThrow(/1 to 300/);
  expect(() => setGoal(w, 'main', 'nobody', { goal: 'x' })).toThrow(/Unknown/);
  setHolder(w, 'main', 'scout', 'person');
  expect(() => setGoal(w, 'main', 'scout', { goal: 'x' })).toThrow(/person holds Scout/);
  expect(setGoal(w, 'main', 'analyst', { goal: 'Keep cutting signup drop-off' }).changed).toBe(true);
  expect(() => setGoal(w, 'main', 'analyst', { goal: 'Another' })).toThrow(/already keeps a goal/);
  expect(goalOf(w)).toMatchObject({ status: 'active', pass: 0, task: null });
  expect(() => setGoal(w, 'main', 'analyst', { id: goalOf(w).id, verdict: 'approve' })).toThrow(
    /Nothing from this goal waits/,
  );
});

test('each pass waits on the Owner, and the verdict starts the next with the reason in its briefing', async () => {
  const { path, w } = home();
  let n = 0;
  const { factory, briefings } = agent(() => `Proposal ${++n}: shorten the host form.`);
  const d = { writer: w, repoRoot, fwHome: path, env: {}, keychain: false, adapterFactory: factory };
  setGoal(w, 'main', 'analyst', { goal: 'Keep cutting signup drop-off' });
  const first = advanceGoals(w).started;
  expect(first).toHaveLength(1);
  expect(advanceGoals(w).started).toEqual([]);
  await runTask(d, first[0]!);
  expect(goalOf(w)).toMatchObject({ status: 'waiting', pass: 1, task: first[0] });
  expect(advanceGoals(w).started).toEqual([]);
  const shown = officeView({ reader: w, repoRoot, fwHome: path }).buildings[0]!.goals!;
  expect(shown[0]).toMatchObject({
    seat: 'Usability analyst',
    status: 'waiting',
    proposal: 'Proposal 1: shorten the host form.',
  });

  setGoal(w, 'main', 'analyst', { id: goalOf(w).id, verdict: 'reject', reason: 'We tried that in May.' });
  expect(readTasks(w).find((t) => t.id === first[0])?.done).toBe(true);
  const second = advanceGoals(w).started;
  expect(second).toHaveLength(1);
  await runTask(d, second[0]!);
  const seen = briefings.at(-1)!.standing_goal as {
    goal: string;
    owner_verdicts: { verdict: string; reason: string }[];
    last_proposal: string;
  };
  expect(seen.goal).toBe('Keep cutting signup drop-off');
  expect(seen.owner_verdicts).toEqual([{ pass: 1, verdict: 'rejected', reason: 'We tried that in May.' }]);
  expect(seen.last_proposal).toBe('Proposal 1: shorten the host form.');
  expect(goalOf(w)).toMatchObject({ status: 'waiting', pass: 2 });
});

test('three empty passes put the goal to sleep until the Owner wakes it; a stopped goal starts nothing', async () => {
  const { path, w } = home();
  const { factory } = agent(() => 'Nothing worth doing: traffic is flat this week.');
  const d = { writer: w, repoRoot, fwHome: path, env: {}, keychain: false, adapterFactory: factory };
  setGoal(w, 'main', 'analyst', { goal: 'Keep cutting signup drop-off' });
  let clock = Date.now();
  for (let i = 1; i <= 3; i++) {
    const s = advanceGoals(w, new Date(clock)).started;
    expect(s).toHaveLength(1);
    await runTask(d, s[0]!);
    expect(goalOf(w).empty).toBe(i);
    // The next pass waits a day.
    const next = Date.parse(goalOf(w).next_at!);
    expect(next - Date.now()).toBeGreaterThan(23 * 60 * 60_000);
    expect(advanceGoals(w, new Date(next - 60_000)).started).toEqual([]);
    clock = next + 1_000;
  }
  expect(goalOf(w).status).toBe('dormant');
  expect(advanceGoals(w, new Date(clock)).started).toEqual([]);
  setGoal(w, 'main', 'analyst', { id: goalOf(w).id, wake: true });
  expect(goalOf(w)).toMatchObject({ status: 'active', empty: 0 });
  setGoal(w, 'main', 'analyst', { id: goalOf(w).id, stop: true });
  expect(advanceGoals(w, new Date(clock)).started).toEqual([]);
  expect(goalOf(w).status).toBe('stopped');
});
