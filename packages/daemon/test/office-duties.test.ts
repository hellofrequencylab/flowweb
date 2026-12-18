// FW-C-233: a seat's daily duty becomes today's to-do at its time, runs once with the briefing, and waits on the Owner.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openStore } from '@fw/eventlog';
import { afterEach, expect, test } from 'vitest';
import { ensureFwHome } from '../src/index.ts';
import { dutiesDue, readDuties, setDuty, startDuties } from '../src/office/duties.ts';
import { officeView } from '../src/office/index.ts';
import { runTask } from '../src/office/run.ts';
import { setHolder } from '../src/office/seats.ts';
import { readTasks } from '../src/office/tasks.ts';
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
  return { path: h.path, w: store.writer! };
}

const at = (day: string, time: string) => new Date(`${day}T${time}:00`);

test('a duty is checked, saved and shown on its seat; a bad one is refused in words', () => {
  const { path, w } = home();
  expect(() => setDuty(w, 'main', 'cfo', { name: 'Spend check' })).toThrow(/name and a time/);
  expect(() => setDuty(w, 'main', 'cfo', { name: 'x', time: '7:30' })).toThrow(/HH:MM/);
  expect(() => setDuty(w, 'main', 'cfo', { send: true })).toThrow(/name, time, on and notes/);
  expect(() => setDuty(w, 'main', 'cfo', { remove: true, on: false })).toThrow(/on its own/);
  expect(
    setDuty(w, 'main', 'cfo', { name: 'Check AI spend', time: '07:30', notes: 'Claude plan $100 a month' }),
  ).toEqual({ changed: true });
  expect(setDuty(w, 'main', 'cfo', { on: true })).toEqual({ changed: false });
  const cfo = officeView({ reader: w, repoRoot, fwHome: path })
    .buildings[0]!.departments.flatMap((d) => d.members)
    .find((m) => m.id === 'cfo')!;
  expect(cfo.duty).toEqual({
    name: 'Check AI spend',
    time: '07:30',
    on: true,
    notes: 'Claude plan $100 a month',
    last_day: null,
  });
  expect(setDuty(w, 'main', 'cfo', { remove: true })).toEqual({ changed: true });
  expect(readDuties(w).main?.cfo).toBeUndefined();
});

test('a duty makes one to-do a day at its time, not before, not twice, and not for a seat a person holds', () => {
  const { w } = home();
  setDuty(w, 'main', 'cmo', { name: 'Morning marketing check', time: '07:30' });
  setDuty(w, 'main', 'cfo', { name: 'Spend check', time: '07:00', on: false });
  setDuty(w, 'main', 'coo', { name: 'Ops check', time: '07:00' });
  setHolder(w, 'main', 'coo', 'person');
  expect(dutiesDue(w, at('2026-12-11', '07:29'))).toEqual([]);
  const first = startDuties(w, at('2026-12-11', '07:31'));
  expect(first.started).toHaveLength(1);
  expect(first.failed).toEqual([]);
  const task = readTasks(w).find((t) => t.id === first.started[0])!;
  expect(task).toMatchObject({ team: 'main', role: 'cmo', name: 'Morning marketing check', done: false });
  expect(task.run?.status).toBe('running');
  expect(startDuties(w, at('2026-12-11', '09:00')).started).toEqual([]);
  expect(readDuties(w).main?.cmo).toMatchObject({ last_day: '2026-12-11', last_task: task.id });

  // The next day's to-do replaces yesterday's once it has finished.
  w.run(
    'UPDATE settings SET value = replace(value, \'"status":"running"\', \'"status":"review"\') WHERE key = \'office_tasks\'',
  );
  const next = startDuties(w, at('2026-12-12', '08:00'));
  expect(next.started).toHaveLength(1);
  expect(readTasks(w).find((t) => t.id === task.id)?.done).toBe(true);
  expect(
    readTasks(w)
      .filter((t) => !t.done)
      .map((t) => t.id),
  ).toEqual(next.started);
});

test("the duty's run is given the briefing and the Owner's notes, and waits on the Owner", async () => {
  const { path, w } = home();
  setDuty(w, 'main', 'cfo', {
    name: 'Check AI spend and subscriptions',
    // 00:00 so the duty is due whatever hour CI runs at: at 06:00 this failed every run before 06:00 local.
    time: '00:00',
    notes: 'ChatGPT plan, monthly',
  });
  w.run(
    `INSERT INTO spend_entries(id, kind, vendor, model, tokens_in, tokens_out, usd, idempotency_key)
     VALUES ('spd_test1', 'model_tokens', 'anthropic', 'm', 100, 50, 1.25, 'test:1')`,
  );
  const { started } = startDuties(w, new Date());
  expect(started).toHaveLength(1);
  let seen: Record<string, unknown> | null = null;
  let goal = '';
  const factory = (() => ({
    start: (input: { workspace: { path: string }; work_order: { goal: string } }) => {
      goal = input.work_order.goal;
      seen = JSON.parse(readFileSync(join(input.workspace.path, 'briefing.json'), 'utf8'));
      writeFileSync(join(input.workspace.path, 'result.md'), 'Spend this week: $1.25 on anthropic.');
      return {
        events: (async function* () {})(),
        result: Promise.resolve({ status: 'completed', turns: 2, cost: { usd: 0 } }),
      };
    },
  })) as never;
  await runTask(
    { writer: w, repoRoot, fwHome: path, env: {}, keychain: false, adapterFactory: factory },
    started[0]!,
  );
  expect(goal).toMatch(/briefing\.json/);
  expect(seen).toMatchObject({
    duty: { name: 'Check AI spend and subscriptions', owner_notes: 'ChatGPT plan, monthly' },
    ai_spend: { last_7_days_by_vendor: [expect.objectContaining({ vendor: 'anthropic', usd: 1.25 })] },
  });
  expect(Array.isArray((seen as unknown as { flows: unknown[] }).flows)).toBe(true);
  expect(readTasks(w).find((t) => t.id === started[0])?.run).toMatchObject({
    status: 'review',
    result: 'Spend this week: $1.25 on anthropic.',
  });
  const runs = join(path, 'office', 'runs');
  expect(existsSync(runs) && readdirSync(runs).length).toBe(1);
});
