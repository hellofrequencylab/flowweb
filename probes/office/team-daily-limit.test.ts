// Probe for FW-C-288 (a team can have a hard limit on office runs and dollars a day):
// `pnpm probe office/team-daily-limit`. Tier 0.
// Surfaces: packages/daemon/src/office/limits.ts and office/run.ts on a fresh FW_HOME, with
// $FW_HOME/office/limits.json and the fake adapter.
//
// Proves: with no limits file every team runs as before; at the run limit or the dollar limit the run is
// refused before any AI is called and the to-do is kept with the reason in plain words; the count starts
// again each day; a limits file that cannot be read stops every team and records an event.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openStore } from '../../packages/eventlog/src/index.ts';
import { afterEach, expect, test } from 'vitest';
import { ensureFwHome } from '../../packages/daemon/src/index.ts';
import { takeRun, teamLimit, usedToday } from '../../packages/daemon/src/office/limits.ts';
import { runTask } from '../../packages/daemon/src/office/run.ts';
import { changeTask, readTasks } from '../../packages/daemon/src/office/tasks.ts';
import { tempHome } from '../../packages/daemon/test/api-fixtures.ts';

const repoRoot = resolve(import.meta.dirname, '../..');
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.shift()?.();
});

function home(limits?: unknown) {
  const h = tempHome();
  cleanups.push(h.cleanup);
  ensureFwHome(h.path);
  const store = openStore({ path: join(h.path, 'db', 'fw.sqlite'), lockPath: join(h.path, 'fwd.lock') });
  cleanups.unshift(() => store.close());
  if (limits !== undefined) {
    mkdirSync(join(h.path, 'office'), { recursive: true });
    writeFileSync(
      join(h.path, 'office', 'limits.json'),
      typeof limits === 'string' ? limits : JSON.stringify(limits),
    );
  }
  return { path: h.path, w: store.writer! };
}

/** A stand-in agent that writes a result and reports a cost. */
const agent = (usd: number) =>
  (() => ({
    start: (input: { workspace: { path: string } }) => {
      writeFileSync(join(input.workspace.path, 'result.md'), 'Done.');
      return {
        events: (async function* () {})(),
        result: Promise.resolve({
          status: 'completed',
          turns: 1,
          cost: { usd, input_tokens: 1, output_tokens: 1 },
        }),
      };
    },
  })) as never;

const run = async (path: string, w: ReturnType<typeof home>['w'], name: string, usd = 0.1) => {
  const { task } = changeTask(w, 'main', 'coo', { name, run: true });
  await runTask(
    { writer: w, repoRoot, fwHome: path, env: {}, keychain: false, adapterFactory: agent(usd) },
    task!.id,
  );
  return readTasks(w).find((t) => t.id === task!.id)!.run!;
};
const runDirs = (path: string) =>
  existsSync(join(path, 'office', 'runs')) ? readdirSync(join(path, 'office', 'runs')).length : 0;
const stops = (w: ReturnType<typeof home>['w']) =>
  w.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM events WHERE type = 'system.health_degraded' AND payload LIKE '%office_limit%'",
  )?.n ?? 0;

test('a team with no limit runs as before, and no count is kept', async () => {
  const { path, w } = home();
  expect(teamLimit(path, 'main')).toBeNull();
  for (const n of ['one', 'two', 'three', 'four']) expect((await run(path, w, n)).status).toBe('review');
  expect(existsSync(join(path, 'office', 'limits-state.json'))).toBe(false);
  const other = home({ teams: { darklord: { runs_per_day: 0 } } });
  expect((await run(other.path, other.w, 'not my team')).status).toBe('review');
});

test('the run past the daily count does not start, says why, and records one event', async () => {
  const { path, w } = home({ teams: { main: { runs_per_day: 2 } } });
  expect((await run(path, w, 'one')).status).toBe('review');
  expect((await run(path, w, 'two')).status).toBe('review');
  expect(stops(w)).toBe(0);
  const third = await run(path, w, 'three');
  expect(third).toMatchObject({ status: 'failed', result: null });
  expect(third.error).toBe("This team's limit of 2 runs a day is reached, so this did not run.");
  expect(runDirs(path)).toBe(2);
  expect(stops(w)).toBe(1);
  expect(usedToday(w, path, 'main', new Date())).toMatchObject({ runs: 2 });
});

test('the dollar limit counts what the runs recorded', async () => {
  const { path, w } = home({ teams: { main: { usd_per_day: 0.25 } } });
  expect((await run(path, w, 'one', 0.16)).status).toBe('review');
  expect((await run(path, w, 'two', 0.16)).status).toBe('review');
  const used = usedToday(w, path, 'main', new Date());
  expect(used === 'broken' ? Number.NaN : used.usd).toBeCloseTo(0.32);
  expect((await run(path, w, 'three', 0.16)).error).toMatch(
    /limit of \$0\.25 a day is reached \(\$0\.32 spent\)/,
  );
});

test('the count starts again on a new local day', () => {
  const { path, w } = home({ teams: { main: { runs_per_day: 1 } } });
  const day1 = new Date('2026-12-30T09:00:00');
  expect(takeRun(w, path, 'main', 'office_task:a:1', day1)).toBeNull();
  expect(takeRun(w, path, 'main', 'office_task:b:1', day1)).toMatch(/limit of 1 runs a day/);
  expect(takeRun(w, path, 'main', 'office_task:c:1', new Date('2026-12-31T00:05:00'))).toBeNull();
});

test('a limits file that cannot be read stops every run until it is fixed', async () => {
  for (const bad of [
    '{ not json',
    { teams: [] },
    { teams: { main: { runs_per_day: -1 } } },
    { teams: { main: {} } },
  ]) {
    const { path, w } = home(bad);
    expect(teamLimit(path, 'main')).toBe('broken');
    expect((await run(path, w, 'one')).error).toMatch(/limits file cannot be read/);
    expect(runDirs(path)).toBe(0);
  }
});

test('a count of today that cannot be read stops the run: it is never read as nothing used', async () => {
  for (const bad of ['{ not json', '[]', JSON.stringify({ day: 'today' }), JSON.stringify({ day: 'today', teams: { main: 'x' } })]) {
    const { path, w } = home({ teams: { main: { runs_per_day: 5 } } });
    mkdirSync(join(path, 'office'), { recursive: true });
    writeFileSync(join(path, 'office', 'limits-state.json'), bad);
    expect(usedToday(w, path, 'main', new Date())).toBe('broken');
    expect((await run(path, w, 'one')).error).toMatch(/count of today's office runs cannot be read/);
    expect(runDirs(path)).toBe(0);
  }
});
