// FW-C-231: a to-do runs once through the seat's agent and its result waits on the Owner.
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openStore } from '@fw/eventlog';
import { afterEach, expect, test } from 'vitest';
import { ensureFwHome } from '../src/index.ts';
import { officeView } from '../src/office/index.ts';
import { runTask } from '../src/office/run.ts';
import { setHolder, setSeatInfo } from '../src/office/seats.ts';
import { changeTask, readTasks } from '../src/office/tasks.ts';
import { setTeamMember } from '../src/team/index.ts';
import { tempHome } from './api-fixtures.ts';

const repoRoot = resolve(import.meta.dirname, '../../..');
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
  setTeamMember(w, 'main', 'writer', { title: 'Writer', enabled: true, reports_to: 'coo' });
  setSeatInfo(w, 'main', 'writer', { room: 'staff', apps: ['writers-block'] });
  return { path: h.path, w };
}

/** A stand-in agent: it writes `text` as result.md (or nothing) and records the order it was given. */
function agent(text: string | null) {
  const seen: { goal?: string; touches?: string[] } = {};
  const factory = () => ({
    start: (input: {
      workspace: { path: string };
      work_order: { goal: string; scope: { touches: string[] } };
    }) => {
      seen.goal = input.work_order.goal;
      seen.touches = input.work_order.scope.touches;
      if (text !== null) writeFileSync(join(input.workspace.path, 'result.md'), text);
      return {
        events: (async function* () {})(),
        result: Promise.resolve({
          status: 'completed',
          turns: 3,
          cost: { usd: 0.02, input_tokens: 10, output_tokens: 20 },
        }),
      };
    },
  });
  return { seen, factory: factory as never };
}

test('a run moves a to-do to In progress, then Waiting on you with what the agent wrote', async () => {
  const { path, w } = home();
  const { task } = changeTask(w, 'main', 'writer', { name: 'Draft the winter newsletter', run: true });
  const item = () => officeView({ reader: w, repoRoot, fwHome: path }).buildings[0]!.staff_items[0]!;
  expect(item()).toMatchObject({ status: 'running', run: 'running', running: 1 });

  const a = agent('# Winter newsletter\n\nHello neighbors — the season is here.');
  await runTask(
    { writer: w, repoRoot, fwHome: path, env: {}, keychain: false, adapterFactory: a.factory },
    task!.id,
  );
  expect(a.seen.touches).toEqual(['result.md']);
  expect(a.seen.goal).toMatch(/Never send, post, publish, email or buy anything/);
  expect(a.seen.goal).toMatch(/Writer's Block/);
  expect(item()).toMatchObject({ status: 'waiting', run: 'review', open_asks: 1 });
  expect(item().result).toBe('# Winter newsletter\n\nHello neighbors, the season is here.');
  expect(officeView({ reader: w, repoRoot, fwHome: path }).waiting_on_you).toBeGreaterThanOrEqual(1);
  const spent = w.get<{ usd: number }>(
    "SELECT usd FROM spend_entries WHERE idempotency_key LIKE 'office_task:%'",
  );
  expect(spent?.usd).toBe(0.02);

  changeTask(w, 'main', 'writer', { id: task!.id, done: true });
  expect(item()).toMatchObject({ status: 'done', run: null, result: null });
  expect(() => changeTask(w, 'main', 'writer', { id: task!.id, run: true })).toThrow(/Reopen/);
});

test('a run that writes nothing, or a seat a person holds, fails in words', async () => {
  const { path, w } = home();
  const { task } = changeTask(w, 'main', 'writer', { name: 'Plan the launch post', run: true });
  await runTask(
    { writer: w, repoRoot, fwHome: path, env: {}, keychain: false, adapterFactory: agent(null).factory },
    task!.id,
  );
  expect(readTasks(w)[0]!.run).toMatchObject({
    status: 'failed',
    error: 'The agent finished without writing a result.',
  });
  expect(() => changeTask(w, 'main', 'writer', { id: task!.id, run: true })).not.toThrow();
  expect(() => changeTask(w, 'main', 'writer', { id: task!.id, run: true })).toThrow(/already running/);

  setHolder(w, 'main', 'writer', 'person');
  await runTask(
    { writer: w, repoRoot, fwHome: path, env: {}, keychain: false, adapterFactory: agent('x').factory },
    task!.id,
  );
  expect(readTasks(w)[0]!.run).toMatchObject({
    status: 'failed',
    error: 'A person holds this seat, so no agent ran it.',
  });
});
