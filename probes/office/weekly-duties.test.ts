// Probe for FW-C-279 (a seat's duty can run on chosen weekdays: a Friday tech scan, a Monday review):
// `pnpm probe office/weekly-duties`. Tier 0.
// Surfaces: packages/daemon/src/office/duties.ts on a fresh FW_HOME (settings('office_duties'), dutiesDue,
// startDuties), the Office view, and the hosted relay's check of a team.edit duty (hosted/server/requests.mjs).
//
// Proves, in order:
//   1. A duty takes days: a list of mon..sun (kept in week order, all seven means every day) or null; anything
//      else is refused in words, by fwd and by the hosted relay.
//   2. A Friday duty makes no to-do on Thursday, makes one on Friday at its time and not twice that day, and
//      none on Saturday; a Monday duty makes one on Monday.
//   3. A duty with no days still runs every day, and the Office view shows a duty's days.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { openStore } from '../../packages/eventlog/src/index.ts';
import { ensureFwHome } from '../../packages/daemon/src/index.ts';
import * as duties from '../../packages/daemon/src/office/duties.ts';
import { officeView } from '../../packages/daemon/src/office/index.ts';
import { setTeamMember } from '../../packages/daemon/src/team/index.ts';

const repoRoot = resolve(import.meta.dirname, '../..');
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.shift()?.();
});

function home() {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'fw-probe-weekly-')));
  cleanups.push(() => rmSync(path, { recursive: true, force: true }));
  ensureFwHome(path);
  const store = openStore({ path: join(path, 'db', 'fw.sqlite'), lockPath: join(path, 'fwd.lock') });
  cleanups.unshift(() => store.close());
  const w = store.writer!;
  setTeamMember(w, 'main', 'cto', { enabled: true });
  setTeamMember(w, 'main', 'scout', { title: 'Tech scout', enabled: true, reports_to: 'cto' });
  return { path, w };
}

// 2027-01-07 is a Thursday, so 01-08 is Friday, 01-09 Saturday and 01-11 Monday.
const at = (day: string, time: string) => new Date(`${day}T${time}:00`);
const due = (w: Parameters<typeof duties.dutiesDue>[0], when: Date) =>
  duties.dutiesDue(w, when).map((d) => `${d.team}/${d.role}`);

test('a duty takes weekdays or null, and refuses anything else, in fwd and in the hosted relay', async () => {
  const { w } = home();
  expect(duties.WEEKDAYS, 'duties.ts exports WEEKDAYS (no weekday duties)').toBeDefined();
  expect(() => duties.setDuty(w, 'main', 'scout', { name: 'Scan', time: '09:00', days: ['friday'] })).toThrow(/days/);
  expect(() => duties.setDuty(w, 'main', 'scout', { name: 'Scan', time: '09:00', days: [] })).toThrow(/days/);
  expect(() => duties.setDuty(w, 'main', 'scout', { name: 'Scan', time: '09:00', days: 'fri' })).toThrow(/days/);
  duties.setDuty(w, 'main', 'scout', { name: 'Scan for new web tech', time: '09:00', days: ['fri'] });
  expect(duties.readDuties(w).main?.scout?.days).toEqual(['fri']);
  duties.setDuty(w, 'main', 'cto', { name: 'Weekly review', time: '08:00', days: ['thu', 'mon', 'mon'] });
  expect(duties.readDuties(w).main?.cto?.days).toEqual(['mon', 'thu']);
  duties.setDuty(w, 'main', 'cto', { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] });
  expect(duties.readDuties(w).main?.cto?.days ?? null).toBeNull();
  duties.setDuty(w, 'main', 'cto', { days: ['mon'] });

  const { requestOf } = (await import('../../hosted/server/requests.mjs')) as {
    requestOf: (method: string, path: string, body: unknown) => { kind?: string; error?: string };
  };
  const route = '/team/frequency/tech-scout';
  const ok = requestOf('POST', route, { duty: { name: 'Scan', time: '09:00', days: ['fri'] } });
  expect(ok.error, 'the hosted relay refuses a duty with days').toBeUndefined();
  expect(ok.kind).toBe('team.edit');
  expect(requestOf('POST', route, { duty: { days: null } }).error).toBeUndefined();
  expect(requestOf('POST', route, { duty: { days: ['someday'] } }).error).toBeTruthy();
  expect(requestOf('POST', route, { duty: { days: [] } }).error).toBeTruthy();
});

test('a weekly duty runs only on its days, once, and a daily one still runs every day', () => {
  const { path, w } = home();
  duties.setDuty(w, 'main', 'scout', { name: 'Scan for new web tech', time: '09:00', days: ['fri'] });
  duties.setDuty(w, 'main', 'cto', { name: 'Weekly review', time: '08:00', days: ['mon'] });
  duties.setDuty(w, 'main', 'cfo', { name: 'Spend check', time: '07:00' });

  expect(due(w, at('2027-01-07', '10:00'))).toEqual(['main/cfo']);
  duties.startDuties(w, at('2027-01-07', '10:00'));
  expect(due(w, at('2027-01-08', '08:59'))).toEqual(['main/cfo']);
  const fri = duties.startDuties(w, at('2027-01-08', '09:01'));
  expect(fri.failed).toEqual([]);
  expect(fri.started).toHaveLength(2);
  expect(due(w, at('2027-01-08', '12:00'))).toEqual([]);
  expect(due(w, at('2027-01-09', '10:00'))).toEqual(['main/cfo']);
  duties.startDuties(w, at('2027-01-09', '10:00'));
  expect(due(w, at('2027-01-11', '08:30')).sort()).toEqual(['main/cfo', 'main/cto']);

  const shown = officeView({ reader: w, repoRoot, fwHome: path })
    .buildings[0]!.departments.flatMap((d) => d.members)
    .find((m) => m.id === 'scout');
  expect(shown?.duty?.days).toEqual(['fri']);
});
