// FW-C-228: to-dos in the Office: add, move, finish, remove; shown in the holder's department.
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { officeView } from '../src/office/index.ts';
import { changeTask, readTasks } from '../src/office/tasks.ts';
import { TeamError } from '../src/team/index.ts';
import { tempHome, withWriter } from './api-fixtures.ts';

const repoRoot = resolve(import.meta.dirname, '../../..');
const now = () => new Date();

test('a to-do lands in the department of the seat that holds it, and moves and finishes', () => {
  const home = tempHome();
  try {
    withWriter(home.path, (w) => {
      const { task } = changeTask(w, 'main', 'coo', { name: '  Call the venue  ', due: '2026-12-11' }, now);
      expect(task).toMatchObject({ name: 'Call the venue', due: '2026-12-11', done: false, role: 'coo' });
      const view = () => officeView({ reader: w, repoRoot, fwHome: home.path });
      const ops = () => view().buildings[0]!.departments.find((d) => d.key === 'operations')!;
      expect(ops().items.find((i) => i.id === task!.id)).toMatchObject({
        kind: 'task',
        status: 'next',
        due: '2026-12-11',
        owner: 'coo',
      });
      // Sent to the CFO: it moves to Finance.
      changeTask(w, 'main', 'cfo', { id: task!.id }, now);
      expect(ops().items.some((i) => i.id === task!.id)).toBe(false);
      const fin = view().buildings[0]!.departments.find((d) => d.key === 'finance')!;
      expect(fin.items.find((i) => i.id === task!.id)?.owner).toBe('cfo');
      // Done today: in Done today, counted.
      changeTask(w, 'main', 'cfo', { id: task!.id, done: true }, now);
      const done = view().buildings[0]!.departments.find((d) => d.key === 'finance')!;
      expect(done.items.find((i) => i.id === task!.id)).toMatchObject({ status: 'done', done_today: 1 });
      expect(changeTask(w, 'main', 'cfo', { id: task!.id, done: true }, now).changed).toBe(false);
      changeTask(w, 'main', 'cfo', { id: task!.id, remove: true }, now);
      expect(readTasks(w)).toEqual([]);
    });
  } finally {
    home.cleanup();
  }
});

test('bad to-dos are refused in words', () => {
  const home = tempHome();
  try {
    withWriter(home.path, (w) => {
      expect(() => changeTask(w, 'main', 'coo', { name: '' }, now)).toThrow(TeamError);
      expect(() => changeTask(w, 'main', 'coo', { name: 'x', due: 'Friday' }, now)).toThrow(/YYYY-MM-DD/);
      expect(() => changeTask(w, 'main', 'coo', { id: 't-nothere1' }, now)).toThrow(/Unknown/);
      expect(() => changeTask(w, 'main', 'coo', { name: 'x', run: 'yes' } as never, now)).toThrow(
        /run is true/,
      );
    });
  } finally {
    home.cleanup();
  }
});
