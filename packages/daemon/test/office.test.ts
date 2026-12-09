// FW-C-222: the Office read joins teams, flow owners, the Supervisor, drafts and today's reports.
import { resolve } from 'node:path';
import type { Writer } from '@fw/eventlog';
import { expect, test } from 'vitest';
import { officeView } from '../src/office/index.ts';
import { setFlowEnabled } from '../src/overseer/index.ts';
import { tempHome, withWriter } from './api-fixtures.ts';

const repoRoot = resolve(import.meta.dirname, '../../..');

function put(w: Writer, key: string, value: unknown) {
  w.run(
    `INSERT INTO settings(key, value, trust_tier, description, updated_by) VALUES (?, ?, 1, 'test', 'test')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, JSON.stringify(value)],
  );
}

test('a live cycle shows in its department on the team of its project, with seats and CEOs', () => {
  const home = tempHome();
  try {
    withWriter(home.path, (w) => {
      put(w, 'project_labels', { prj_frequency1: { brand: 'Frequency' } });
      setFlowEnabled(w, repoRoot, 'host-moments', true);
      const v = officeView({
        reader: w,
        repoRoot,
        fwHome: home.path,
        inFlight: () => ({ 'host-moments': 1 }),
      });
      expect(v.seats).toEqual({ max: 4, used: 1 });
      expect(v.buildings.map((b) => b.team)).toEqual(['main', 'frequency']);
      const [main, fq] = v.buildings;
      expect(main!.ceo.name).toBe('Kevin');
      expect(fq!.ceo.name).toBe('Juniper');
      const mkt = fq!.departments.find((d) => d.key === 'marketing')!;
      const item = mkt.items.find((i) => i.id === 'host-moments');
      expect(item).toMatchObject({ status: 'running', running: 1, owner: null, kind: 'flow' });
      expect(mkt.working).toBe(1);
      expect(fq!.working_now).toBe(1);
      expect(main!.working_now).toBe(0);
      // Not hired by default: only CEO, COO and CFO are on.
      expect(mkt.hired).toBe(false);
      expect(fq!.departments.find((d) => d.key === 'operations')!.hired).toBe(true);
      // A flow that is off is listed as off, never as working.
      const off = fq!.departments.flatMap((d) => d.items).find((i) => i.id === 'local-pulse');
      expect(off?.status).toBe('off');
      expect(v.pool.length).toBeGreaterThanOrEqual(8);
      expect(v.building.map((b) => b.id)).toContain('watchdog');
    });
  } finally {
    home.cleanup();
  }
});

test("an owned flow moves to its owner's team and department, and today's reports count", () => {
  const home = tempHome();
  try {
    withWriter(home.path, (w) => {
      put(w, 'project_labels', { prj_frequency1: { brand: 'Frequency' } });
      put(w, 'team_flow_ownership', { 'host-moments': { team: 'main', role: 'cfo' } });
      setFlowEnabled(w, repoRoot, 'host-moments', true);
      const v = officeView({ reader: w, repoRoot, fwHome: home.path, inFlight: () => ({}) });
      const fin = v.buildings[0]!.departments.find((d) => d.key === 'finance')!;
      const item = fin.items.find((i) => i.id === 'host-moments');
      expect(item?.owner).toBe('cfo');
      expect(['next', 'held']).toContain(item?.status);
      expect(v.buildings[1]!.departments.flatMap((d) => d.items).some((i) => i.id === 'host-moments')).toBe(
        false,
      );
      expect(v.waiting_on_you).toBe(0);
    });
  } finally {
    home.cleanup();
  }
});
