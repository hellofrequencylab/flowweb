// FW-C-230: a seat the Owner adds to Shared Staff, with the apps its work can go to.
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { officeView } from '../src/office/index.ts';
import { setSeatInfo } from '../src/office/seats.ts';
import { changeTask } from '../src/office/tasks.ts';
import { setTeamMember } from '../src/team/index.ts';
import { tempHome, withWriter } from './api-fixtures.ts';

const repoRoot = resolve(import.meta.dirname, '../../..');

test('a new Writer seat sits in Shared Staff with Writers Block, and holds its own to-dos', () => {
  const home = tempHome();
  try {
    withWriter(home.path, (w) => {
      setTeamMember(w, 'main', 'writer', { title: 'Writer', enabled: true, reports_to: 'coo' });
      expect(setSeatInfo(w, 'main', 'writer', { room: 'staff', apps: ['writers-block'] }).changed).toBe(true);
      expect(setSeatInfo(w, 'main', 'writer', { room: 'staff', apps: ['writers-block'] }).changed).toBe(
        false,
      );
      const view = () => officeView({ reader: w, repoRoot, fwHome: home.path }).buildings[0]!;
      const seat = view().staff.find((m) => m.id === 'writer');
      expect(seat).toMatchObject({ title: 'Writer', level: 'staff', apps: ['writers-block'] });
      expect(view().departments.some((d) => d.members.some((m) => m.id === 'writer'))).toBe(false);

      const { task } = changeTask(w, 'main', 'writer', { name: 'Draft the winter newsletter' });
      expect(view().staff_items.map((i) => i.id)).toEqual([task!.id]);

      setSeatInfo(w, 'main', 'writer', { room: null, apps: [] });
      expect(view().staff).toEqual([]);
      expect(
        view()
          .departments.find((d) => d.key === 'operations')!
          .members.some((m) => m.id === 'writer'),
      ).toBe(true);
      expect(() => setSeatInfo(w, 'main', 'writer', { apps: ['email'] })).toThrow(/room/);
      expect(() => setSeatInfo(w, 'main', 'writer', { room: 'roof' })).toThrow(/room/);
    });
  } finally {
    home.cleanup();
  }
});
