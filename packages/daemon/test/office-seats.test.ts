// FW-C-229: who holds a seat, and the CEO's own to-dos sitting with Leadership.
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { officeView } from '../src/office/index.ts';
import { setHolder } from '../src/office/seats.ts';
import { changeTask } from '../src/office/tasks.ts';
import { tempHome, withWriter } from './api-fixtures.ts';

const repoRoot = resolve(import.meta.dirname, '../../..');

test('a seat can be held by a person, a remote person or a firm, and back by an agent', () => {
  const home = tempHome();
  try {
    withWriter(home.path, (w) => {
      const coo = () =>
        officeView({ reader: w, repoRoot, fwHome: home.path }).buildings[0]!.departments.find(
          (d) => d.key === 'operations',
        )!.lead!;
      expect(coo().holder).toBe('agent');
      expect(setHolder(w, 'main', 'coo', 'remote').changed).toBe(true);
      expect(coo().holder).toBe('remote');
      expect(setHolder(w, 'main', 'coo', 'remote').changed).toBe(false);
      setHolder(w, 'main', 'coo', 'agent');
      expect(coo().holder).toBe('agent');
      expect(() => setHolder(w, 'main', 'coo', 'robot')).toThrow(/agent, a person/);
    });
  } finally {
    home.cleanup();
  }
});

test("the CEO's to-dos sit with Leadership until handed to a department", () => {
  const home = tempHome();
  try {
    withWriter(home.path, (w) => {
      const { task } = changeTask(w, 'main', 'ceo', { name: 'Pick who runs the winter push' });
      const view = () => officeView({ reader: w, repoRoot, fwHome: home.path }).buildings[0]!;
      expect(view().ceo_items.map((i) => i.id)).toEqual([task!.id]);
      changeTask(w, 'main', 'coo', { id: task!.id });
      expect(view().ceo_items).toEqual([]);
      expect(
        view()
          .departments.find((d) => d.key === 'operations')!
          .items.some((i) => i.id === task!.id),
      ).toBe(true);
    });
  } finally {
    home.cleanup();
  }
});
