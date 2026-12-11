// Probe for FW-C-241 (a personality the Owner crafts for each Office seat): `pnpm probe office/persona`. Tier 0.
// probe-timeout-s: 180
// Surfaces: packages/daemon/src/office/persona.ts, the name screen in packages/daemon/src/team/index.ts, the
// office view (packages/daemon/src/office/index.ts) and the Office run (packages/daemon/src/office/run.ts) on a
// fresh FW_HOME, with a stand-in vendor adapter. No network, no real model. fwd keeps personas in
// settings('office_personas') and rides POST /v1/team/{team}/{role} { persona }.
//
// Proves, in order:
//   1. A first persona needs one of the 12 archetypes and a dial; text is limited and screened for slurs; later
//      changes merge; null clears it.
//   2. A seat's name may not be a slur or a real public figure; an ordinary name is fine.
//   3. The office view shows the persona and the roster's suggested archetype, and a persona changes nothing else
//      about the seat (on, holder, duty).
//   4. A run's agent is told its personality, that it is for the note to the Owner only, and the hiring interview;
//      a seat with no persona gets none of it.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { ensureFwHome } from '../../packages/daemon/src/index.ts';
import { setDuty } from '../../packages/daemon/src/office/duties.ts';
import { officeView } from '../../packages/daemon/src/office/index.ts';
import { readPersonas, setPersona } from '../../packages/daemon/src/office/persona.ts';
import { runTask } from '../../packages/daemon/src/office/run.ts';
import { setHolder } from '../../packages/daemon/src/office/seats.ts';
import { changeTask, readTasks } from '../../packages/daemon/src/office/tasks.ts';
import { setTeamMember } from '../../packages/daemon/src/team/index.ts';
import { openStore } from '../../packages/eventlog/src/index.ts';

const repoRoot = resolve(import.meta.dirname, '../..');
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.shift()?.();
});

function home() {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'fw-probe-persona-')));
  cleanups.push(() => rmSync(path, { recursive: true, force: true }));
  ensureFwHome(path);
  const store = openStore({ path: join(path, 'db', 'fw.sqlite'), lockPath: join(path, 'fwd.lock') });
  cleanups.unshift(() => store.close());
  const w = store.writer!;
  setTeamMember(w, 'main', 'cmo', { enabled: true });
  setTeamMember(w, 'main', 'writer', { title: 'Writer', enabled: true, reports_to: 'cmo' });
  return { path, w };
}

test('a persona needs an archetype and a dial, its text is screened, changes merge and null clears it', () => {
  const { w } = home();
  expect(() => setPersona(w, 'main', 'cmo', { dial: 'house' })).toThrow(/archetype and a dial/);
  expect(() => setPersona(w, 'main', 'cmo', { archetype: 'wizard', dial: 'house' })).toThrow(/12 archetypes/);
  expect(() => setPersona(w, 'main', 'cmo', { archetype: 'creator', dial: 'loud' })).toThrow(/straight/);
  expect(() => setPersona(w, 'main', 'cmo', { archetype: 'creator', dial: 'house', voice: 'x' })).toThrow();
  expect(() =>
    setPersona(w, 'main', 'cmo', { archetype: 'creator', dial: 'house', catchphrase: 'x'.repeat(81) }),
  ).toThrow(/80/);
  // A slur, spelled to dodge a plain match, is refused in any text field.
  expect(() =>
    setPersona(w, 'main', 'cmo', { archetype: 'creator', dial: 'house', pet_peeve: ['f', '4', 'g', 'g', '0', 't'].join('') }),
  ).toThrow(/not allowed/);

  expect(
    setPersona(w, 'main', 'cmo', {
      archetype: 'creator',
      dial: 'house',
      catchphrase: 'Make it sing.',
      focus: 'Hosts first',
      hired: true,
    }).changed,
  ).toBe(true);
  expect(setPersona(w, 'main', 'cmo', { dial: 'theatrical', pet_peeve: 'stock photos' }).changed).toBe(true);
  const p = readPersonas(w).main?.cmo;
  expect(p).toMatchObject({
    archetype: 'creator',
    dial: 'theatrical',
    catchphrase: 'Make it sing.',
    pet_peeve: 'stock photos',
    focus: 'Hosts first',
  });
  expect(typeof p?.hired_at).toBe('string');
  expect(setPersona(w, 'main', 'cmo', { catchphrase: 'Make it sing.' }).changed).toBe(false);
  expect(setPersona(w, 'main', 'cmo', null).changed).toBe(true);
  expect(readPersonas(w).main?.cmo).toBeUndefined();
});

test("a seat's name may not be a slur or a real public figure", () => {
  const { w } = home();
  expect(() => setTeamMember(w, 'main', 'cmo', { settings: { name: 'Taylor Swift' } })).toThrow(/public figure/);
  expect(() => setTeamMember(w, 'main', 'cmo', { settings: { name: 'elon  MUSK' } })).toThrow(/public figure/);
  expect(() => setTeamMember(w, 'main', 'cmo', { settings: { name: ['F', 'a', 'g'].join('') } })).toThrow(
    /not allowed/,
  );
  expect(setTeamMember(w, 'main', 'cmo', { settings: { name: 'Rhonda' } }).changed).toBe(true);
  expect(setTeamMember(w, 'main', 'writer', { settings: { name: 'Wendy' } }).changed).toBe(true);
});

test('the office shows the persona and a suggestion, and a persona changes nothing else about the seat', () => {
  const { path, w } = home();
  setHolder(w, 'main', 'writer', 'person');
  setDuty(w, 'main', 'cmo', { name: 'Check the marketing flows', time: '07:30' });
  const seats = () => {
    const b = officeView({ reader: w, repoRoot, fwHome: path }).buildings[0]!;
    return [...b.departments.flatMap((d) => d.members), ...(b.staff ?? [])];
  };
  const strip = (m: Record<string, unknown>) => {
    const { persona: _p, suggested: _s, ...rest } = m;
    return rest;
  };
  const before = seats().find((m) => m.id === 'cmo')!;
  expect(before.persona ?? null).toBeNull();
  expect(before.suggested).toBe('creator');
  setPersona(w, 'main', 'cmo', { archetype: 'jester', dial: 'straight', hired: true });
  const after = seats().find((m) => m.id === 'cmo')!;
  expect(after.persona).toMatchObject({ archetype: 'jester', dial: 'straight' });
  expect(strip(after as never)).toEqual(strip(before as never));
  expect(seats().find((m) => m.id === 'writer')?.holder).toBe('person');
});

test("a run's agent is told its personality for the Owner's note only, with the interview; none without one", async () => {
  const { path, w } = home();
  const goals: Record<string, string> = {};
  const factory = (() => ({
    start: (input: { workspace: { path: string }; work_order: { goal: string } }) => {
      const task = JSON.parse(readFileSync(join(input.workspace.path, 'task.json'), 'utf8'));
      goals[task.to_do] = input.work_order.goal;
      writeFileSync(join(input.workspace.path, 'result.md'), 'Done.');
      return {
        events: (async function* () {})(),
        result: Promise.resolve({ status: 'completed', turns: 1, cost: { usd: 0 } }),
      };
    },
  })) as never;
  setPersona(w, 'main', 'cmo', {
    archetype: 'sage',
    dial: 'house',
    catchphrase: 'Show me the receipts.',
    pet_peeve: 'meetings that could be emails',
    focus: 'Hosts close to their first win',
    avoid: 'Never promise event dates',
    success: 'Five new hosts a month',
  });
  const d = { writer: w, repoRoot, fwHome: path, env: {}, keychain: false, adapterFactory: factory };
  for (const [role, name] of [
    ['cmo', 'Plan the week'],
    ['writer', 'Draft the post'],
  ] as const) {
    changeTask(w, 'main', role, { name, run: true });
    const id = readTasks(w).find((t) => t.name === name)!.id;
    await runTask(d, id);
  }
  const cmo = goals['Plan the week']!;
  expect(cmo).toMatch(/The Sage/);
  expect(cmo).toMatch(/House/);
  expect(cmo).toMatch(/note to the Owner/);
  expect(cmo).toMatch(/brand voice/);
  expect(cmo).toMatch(/never changes the rules/);
  expect(cmo).toContain('Show me the receipts.');
  expect(cmo).toContain('meetings that could be emails');
  expect(cmo).toContain('Never promise event dates');
  expect(cmo).toContain('Five new hosts a month');
  const writer = goals['Draft the post']!;
  expect(writer).not.toMatch(/Your personality/);
  expect(writer).toMatch(/Never send, post, publish/);
});
