// FW-C-235: the morning brief. Chiefs report on their departments, the CEO reads the reports and writes one page.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openStore } from '@fw/eventlog';
import { afterEach, expect, test } from 'vitest';
import { ensureFwHome } from '../src/index.ts';
import { officeView } from '../src/office/index.ts';
import { BRIEF_TASK, REPORT_TASK, readRollups, setRollup, startRollups } from '../src/office/rollup.ts';
import { runTask } from '../src/office/run.ts';
import { setHolder } from '../src/office/seats.ts';
import { changeTask, readTasks, settleRun } from '../src/office/tasks.ts';
import { setTeamMember } from '../src/team/index.ts';
import { tempHome } from './api-fixtures.ts';

const repoRoot = resolve(import.meta.dirname, '../../..');
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.shift()?.();
});

/** A home with a writer under the CMO and an analyst under the CFO; the other chiefs have no one. */
function home() {
  const h = tempHome();
  cleanups.push(h.cleanup);
  ensureFwHome(h.path);
  const store = openStore({ path: join(h.path, 'db', 'fw.sqlite'), lockPath: join(h.path, 'fwd.lock') });
  cleanups.unshift(() => store.close());
  const w = store.writer!;
  for (const chief of ['cmo', 'cfo']) setTeamMember(w, 'main', chief, { enabled: true });
  setTeamMember(w, 'main', 'writer', { title: 'Writer', enabled: true, reports_to: 'cmo' });
  setTeamMember(w, 'main', 'analyst', { title: 'Spend analyst', enabled: true, reports_to: 'cfo' });
  return { path: h.path, w };
}

const at = (day: string, time: string) => new Date(`${day}T${time}:00`);

/** Runs a to-do with a stand-in agent that writes `text`, and answers the briefing it was given. */
async function run(path: string, w: ReturnType<typeof home>['w'], id: string, text: string) {
  let seen: Record<string, unknown> = {};
  const factory = (() => ({
    start: (input: { workspace: { path: string } }) => {
      seen = JSON.parse(readFileSync(join(input.workspace.path, 'briefing.json'), 'utf8'));
      writeFileSync(join(input.workspace.path, 'result.md'), text);
      return {
        events: (async function* () {})(),
        result: Promise.resolve({ status: 'completed', turns: 1, cost: { usd: 0 } }),
      };
    },
  })) as never;
  await runTask({ writer: w, repoRoot, fwHome: path, env: {}, keychain: false, adapterFactory: factory }, id);
  return seen;
}

test('the morning brief is the CEO seat only, checked, and shown on the building', () => {
  const { path, w } = home();
  expect(() => setRollup(w, 'main', 'cmo', { on: true })).toThrow(/CEO/);
  expect(() => setRollup(w, 'main', 'ceo', { on: 'yes' })).toThrow(/true or false/);
  expect(() => setRollup(w, 'main', 'ceo', { chiefs_at: '8:00' })).toThrow(/HH:MM/);
  expect(() => setRollup(w, 'main', 'ceo', { chiefs_at: '09:00', ceo_at: '08:30' })).toThrow(
    /after the chiefs/,
  );
  expect(() => setRollup(w, 'main', 'ceo', { send: true })).toThrow(/on, chiefs_at and ceo_at/);
  expect(setRollup(w, 'main', 'ceo', { on: true })).toEqual({ changed: true });
  expect(setRollup(w, 'main', 'ceo', { on: true })).toEqual({ changed: false });
  expect(officeView({ reader: w, repoRoot, fwHome: path }).buildings[0]!.rollup).toEqual({
    on: true,
    chiefs_at: '08:00',
    ceo_at: '08:30',
    last_day: null,
  });
});

test('chiefs report at their time, once a day; the CEO waits for them, then writes the brief', () => {
  const { w } = home();
  setRollup(w, 'main', 'ceo', { on: true });
  setHolder(w, 'main', 'cfo', 'person');
  expect(startRollups(w, at('2026-12-11', '07:59')).started).toEqual([]);
  const first = startRollups(w, at('2026-12-11', '08:01'));
  expect(first.failed).toEqual([]);
  const reports = readRollups(w).main!.reports;
  // The CFO's seat is held by a person, and a chief with no one under them and no flows has nothing to report.
  expect(Object.keys(reports)).toEqual(['cmo']);
  expect(first.started.sort()).toEqual(Object.values(reports).sort());
  for (const id of first.started)
    expect(readTasks(w).find((t) => t.id === id)).toMatchObject({
      name: REPORT_TASK,
      run: { status: 'running' },
    });
  expect(startRollups(w, at('2026-12-11', '08:05')).started).toEqual([]);
  // A chief still writing holds the brief for up to an hour past its time.
  expect(startRollups(w, at('2026-12-11', '08:31')).started).toEqual([]);
  const late = startRollups(w, at('2026-12-11', '09:31'));
  expect(late.started).toHaveLength(1);
  expect(readTasks(w).find((t) => t.id === late.started[0])).toMatchObject({ role: 'ceo', name: BRIEF_TASK });
  expect(startRollups(w, at('2026-12-11', '10:00')).started).toEqual([]);
  // Off means nothing tomorrow.
  setRollup(w, 'main', 'ceo', { on: false });
  expect(startRollups(w, at('2026-12-12', '09:00')).started).toEqual([]);
});

test("a chief reads its people's results; the CEO reads the reports; the brief closes the reports it read", async () => {
  const { path, w } = home();
  // Due from midnight, so the chiefs report now and the brief can follow.
  setRollup(w, 'main', 'ceo', { chiefs_at: '00:00', ceo_at: '00:01' });
  const { task: seatTask } = changeTask(w, 'main', 'writer', { name: 'Draft the winter post', run: true });
  settleRun(w, seatTask!.id, { result: 'The winter post is drafted.' });
  startRollups(w);
  const reports = readRollups(w).main!.reports;
  const seen = await run(path, w, reports.cmo!, 'Marketing: the winter post is drafted.');
  expect(seen.your_department).toMatchObject({
    results_since_yesterday: [
      expect.objectContaining({ to_do: 'Draft the winter post', result: 'The winter post is drafted.' }),
    ],
  });
  for (const [chief, id] of Object.entries(reports))
    if (chief !== 'cmo') settleRun(w, id, { result: `${chief}: nothing new.` });
  const { started } = startRollups(w);
  expect(started).toHaveLength(1);
  const brief = await run(path, w, started[0]!, 'Good morning. Marketing drafted the winter post.');
  expect(brief.chief_reports).toMatchObject({
    reports: expect.arrayContaining([
      expect.objectContaining({ status: 'review', report: 'Marketing: the winter post is drafted.' }),
    ]),
  });
  const tasks = readTasks(w);
  expect(tasks.find((t) => t.id === started[0])?.run?.status).toBe('review');
  for (const id of Object.values(reports)) expect(tasks.find((t) => t.id === id)?.done).toBe(true);
  // The seat's own result still reaches the Owner.
  expect(tasks.find((t) => t.id === seatTask!.id)?.done).toBe(false);
});
