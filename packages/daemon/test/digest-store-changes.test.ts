// FW-C-204: the daily digest lists the store's product and price changes, and leaves the section
// out on a day with none. latestCatalogDay reads the same record for a page to show.

import { join } from 'node:path';
import type { Catalog } from '@fw/adapters';
import { openStore, type Writer } from '@fw/eventlog';
import { ensureBootstrap, ownerActor } from '@fw/ledger';
import { afterEach, expect, test } from 'vitest';
import { ensureFwHome } from '../src/daemon.ts';
import {
  CATALOG_EVENT_LINES,
  latestCatalogDay,
  runDailyCatalogRecords,
} from '../src/runtime/site-catalog.ts';
import { buildDigest, checkDigest, publishDigest } from '../src/streams/digest/index.ts';
import { tempHome } from './api-fixtures.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

const catalog = (n: number, price = '1.00'): Catalog => ({
  currency: 'USD',
  products: Array.from({ length: n }, (_, i) => ({
    id: `p${i}`,
    title: `Mug ${i}`,
    status: 'active',
    variants: [{ id: `v${i}`, title: 'Default', sku: null, price, compare_at_price: null }],
  })),
});
const tick = () => new Promise((r) => setTimeout(r, 5));
const stamp = () => new Date().toISOString();
/** A home with one project; the site's id is the project's id. */
function home(): { path: string; w: Writer; project: string } {
  const h = tempHome();
  ensureFwHome(h.path);
  const s = openStore({ path: join(h.path, 'db', 'fw.sqlite'), lockPath: join(h.path, 'fwd.lock') });
  cleanups.push(() => {
    s.close();
    h.cleanup();
  });
  const w = s.writer!;
  const project = w.transaction((tx) =>
    ensureBootstrap(tx, { slug: 'shop', name: 'Shop' } as never, ownerActor(tx), () => new Date()),
  ).projectId;
  return { path: h.path, w, project };
}
const store = (lines: { text: string }[]) => lines.filter((l) => l.text.startsWith('Store: '));

test('the digest lists the day the store changed and says nothing on a day it did not', async () => {
  const { path, w, project } = home();
  expect(latestCatalogDay(path, project)).toBeNull();
  let now: Catalog = catalog(2, '49.00');
  const sites = [{ site_id: project, open: () => ({ name: 'unit store', readCatalog: async () => now }) }];
  const from = stamp();

  // Day 1 is the first reading: nothing to compare with, so no store lines at all.
  await runDailyCatalogRecords(path, w, sites, { now: new Date('2026-12-01T09:00:00Z') });
  await tick();
  const mid = stamp();
  const quiet = buildDigest(w, { project, from, to: mid });
  expect(store(quiet.done)).toEqual([]);
  expect(quiet.headline).not.toContain('store');
  expect(checkDigest(w, quiet).ok).toBe(true);
  expect(latestCatalogDay(path, project)).toMatchObject({ day: '2026-12-01', changes: 0, summary: [] });

  // Day 2: one price drops and a product is added.
  now = catalog(3, '49.00');
  now.products[0]!.variants[0]!.price = '39.00';
  await runDailyCatalogRecords(path, w, sites, { now: new Date('2026-12-02T09:00:00Z') });
  await tick();
  const period = { project, from: mid, to: stamp() };
  const report = buildDigest(w, period);
  expect(store(report.done).map((l) => l.text)).toEqual([
    'Store: Price of "Mug 0" (Default) changed from 49.00 USD to 39.00 USD [q:store_changes]',
    'Store: Product "Mug 2" was added [q:store_changes]',
  ]);
  expect(report.headline).toContain('2 store changes');
  expect(checkDigest(w, report)).toMatchObject({ ok: true, problems: [] });
  expect(latestCatalogDay(path, project)).toMatchObject({
    day: '2026-12-02',
    compared_with: '2026-12-01',
    changes: 2,
    currency: 'USD',
    summary: ['Price of "Mug 0" (Default) changed from 49.00 USD to 39.00 USD', 'Product "Mug 2" was added'],
  });
  // Another project's digest never shows this store.
  expect(store(buildDigest(w, { ...period, project: 'prj_other' }).done)).toEqual([]);

  // A store line that was not recorded, or a changed price in one, is refused like any other line.
  const forged = structuredClone(report);
  forged.done[0]!.text = forged.done[0]!.text.replace('39.00', '29.00');
  expect(checkDigest(w, forged).problems.map((p) => p.reason)).toContain('mismatch');
  expect(publishDigest(w, { ...period, report: forged }).published).toBe(false);
  expect(publishDigest(w, period).published).toBe(true);
});

test('a long day shows the first sentences and counts the rest', async () => {
  const { path, w, project } = home();
  let now = catalog(1);
  const sites = [{ site_id: project, open: () => ({ name: 'unit store', readCatalog: async () => now }) }];
  await runDailyCatalogRecords(path, w, sites, { now: new Date('2026-12-01T09:00:00Z') });
  await tick();
  const from = stamp();
  now = catalog(CATALOG_EVENT_LINES + 4);
  await runDailyCatalogRecords(path, w, sites, { now: new Date('2026-12-02T09:00:00Z') });
  await tick();
  const report = buildDigest(w, { project, from, to: stamp() });
  expect(store(report.done)).toHaveLength(CATALOG_EVENT_LINES + 1);
  expect(store(report.done).at(-1)!.text).toBe(
    "Store: 3 more changes are in the day's record [q:store_changes]",
  );
  expect(checkDigest(w, report).ok).toBe(true);
});
