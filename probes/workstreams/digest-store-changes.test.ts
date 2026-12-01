// Probe for FW-C-204 (the daily digest lists the day's product and price changes, and a page can read them):
// `pnpm probe workstreams/digest-store-changes`. Tier 0.
// Surfaces: runDailyCatalogRecords, latestCatalogDay, buildDigest, checkDigest and publishDigest exported
// by packages/daemon/src/index.ts; QUERIES and runQuery exported by packages/ledger/src/index.ts; the
// status_reports table and digest.* events of schema.core.sql; `fw ledger sync` and `fw project add`.
// The store is a stand-in reader in this file, so nothing reaches a network or a real store.
// Proves:
//   1. On a day the store did not change (and on its first reading) the digest has no store line at
//      all, its headline does not mention the store, and latestCatalogDay says 0 changes. Before any
//      record exists latestCatalogDay answers null.
//   2. On a day a price, a compare-at price and a status changed, a product was added and one was
//      removed, the digest lists each as one plain sentence that cites the store_changes query, the
//      headline counts them, the report passes its own check and is published.
//   3. latestCatalogDay returns that same day: its date, the day it was compared with, the count,
//      the currency and the same sentences.
//   4. store_changes is a registered read-only query, and a store line whose price was altered, or
//      one that was never recorded, is refused and not published.
//   5. Another project's digest never shows this store's changes.
//   6. A day with more changes than one event carries lists the first ones and counts the rest.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import * as daemon from '../../packages/daemon/src/index.ts';
import { openStore } from '../../packages/eventlog/src/index.ts';
import * as ledger from '../../packages/ledger/src/index.ts';
import { dbPath, fixtureProject, fw, fwJson } from '../c0/_lib.mjs';

type Fn = (...a: any[]) => any;
const { runDailyCatalogRecords, buildDigest, checkDigest, publishDigest } = daemon;
const latestCatalogDay = (daemon as unknown as { latestCatalogDay: Fn }).latestCatalogDay;

const home = join(mkdtempSync(join(tmpdir(), 'fw-digest-store-')), 'home');
const env = { FW_VENDOR: 'fake' };
type Item = { id: string; title: string; status: string; price: string; was: string | null };
const item = (n: number, price: string, over: Partial<Item> = {}): Item => ({
  id: `p${n}`, title: `Mug ${n}`, status: 'active', price, was: null, ...over,
});
const shelf: { items: Item[] } = { items: [item(1, '49.00'), item(2, '10.00'), item(3, '5.00')] };
const reader = {
  name: 'probe store',
  readCatalog: async () => ({
    currency: 'USD',
    products: shelf.items.map((i) => ({
      id: i.id, title: i.title, status: i.status,
      variants: [{ id: `${i.id}-v`, title: 'Default', sku: null, price: i.price, compare_at_price: i.was }],
    })),
  }),
};
const tick = () => new Promise((r) => setTimeout(r, 10));
const stamp = () => new Date().toISOString();
const storeLines = (r: { done: { text: string }[] }) => r.done.map((l) => l.text).filter((t) => t.startsWith('Store: '));
const day = (n: number) => new Date(`2026-12-0${n}T09:00:00Z`);

describe('FW-C-204 the daily digest lists the day\'s product and price changes', () => {
  test('quiet days say nothing; a changed day is listed, checked, published and readable by a page', async () => {
    // The shop is a project with a ledger (the digest reports on those); "other" is a second project.
    const proj = fixtureProject({ rowId: 'FW-C-966' });
    expect(fw(['ledger', 'sync', '--json'], { home, cwd: proj.work, env }).status, 'fw ledger sync').toBe(0);
    expect(fwJson(['project', 'add', 'other'], { home, env }).status).toBe(0);
    const s = openStore({ path: dbPath(home), lockPath: join(home, 'fwd.lock') });
    try {
      const w = s.writer!;
      const shop = s.reader().get<{ id: string }>('SELECT DISTINCT project_id AS id FROM ledger_rows')!.id;
      const other = s.reader().get<{ id: string }>('SELECT id FROM projects WHERE id <> ?', [shop])!.id;
      const sites = [{ site_id: shop, open: () => reader }];
      expect(typeof latestCatalogDay, 'latestCatalogDay is exported by the daemon').toBe('function');

      // ---- 1. nothing recorded, then a first reading, then an unchanged day ---------------------
      expect(latestCatalogDay(home, shop)).toBeNull();
      const t0 = stamp();
      await runDailyCatalogRecords(home, w, sites, { now: day(1) });
      await runDailyCatalogRecords(home, w, sites, { now: day(2) });
      await tick();
      const t1 = stamp();
      const quiet = buildDigest(w, { project: shop, from: t0, to: t1 });
      expect(storeLines(quiet)).toEqual([]);
      expect(quiet.headline.toLowerCase()).not.toContain('store');
      expect(checkDigest(w, quiet).ok).toBe(true);
      expect(latestCatalogDay(home, shop)).toMatchObject({ day: '2026-12-02', compared_with: '2026-12-01', changes: 0, summary: [] });

      // ---- 2. a day with every kind of change ----------------------------------------------------
      shelf.items = [
        item(1, '39.00', { was: '49.00' }), // price and compare-at
        item(2, '10.00', { status: 'draft' }), // status
        item(4, '12.50'), // added; Mug 3 is removed
      ];
      await runDailyCatalogRecords(home, w, sites, { now: day(3) });
      await tick();
      const period = { project: shop, from: t1, to: stamp() };
      const report = buildDigest(w, period);
      const want = [
        'Price of "Mug 1" (Default) changed from 49.00 USD to 39.00 USD',
        'Compare-at price of "Mug 1" (Default) changed from none to 49.00 USD',
        'Status of "Mug 2" changed from active to draft',
        'Product "Mug 4" was added',
        'Product "Mug 3" was removed',
      ];
      expect(storeLines(report)).toEqual(want.map((t) => `Store: ${t} [q:store_changes]`));
      expect(report.headline).toContain('5 store changes');
      expect(report.headline).toContain('[q:store_changes]');
      expect(checkDigest(w, report)).toMatchObject({ ok: true, problems: [] });

      // ---- 3. the same day, for a page -----------------------------------------------------------
      expect(latestCatalogDay(home, shop)).toMatchObject({
        day: '2026-12-03', compared_with: '2026-12-02', changes: 5, currency: 'USD', summary: want,
      });

      // ---- 4. a registered read-only query; altered or invented store lines are refused ---------
      const q = ledger.QUERIES.find((x) => x.id === 'store_changes');
      expect(q?.sql).toMatch(/^\s*SELECT\b/i);
      expect(q?.sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|PRAGMA)\b|;/i);
      const altered = structuredClone(report);
      altered.done[0]!.text = altered.done[0]!.text.replace('39.00', '29.00');
      expect(checkDigest(w, altered).ok).toBe(false);
      const invented = structuredClone(report);
      invented.done.push({ text: 'Store: Product "Free Lunch" was added [q:store_changes]' });
      invented.done.push({ text: 'Store: Price of "Mug 2" (Default) changed from 10.00 USD to 0.01 USD [q:store_changes]' });
      expect(checkDigest(w, invented).ok).toBe(false);
      expect(publishDigest(w, { ...period, report: altered }).published).toBe(false);
      const pub = publishDigest(w, period);
      expect(pub.published).toBe(true);
      const body = JSON.parse(
        s.reader().get<{ body: string }>('SELECT body FROM status_reports WHERE id = ?', [pub.report_id])!.body,
      );
      expect(storeLines(body)).toHaveLength(5);
      const types = s.reader().all<{ type: string }>("SELECT type FROM events WHERE type LIKE 'digest.%' ORDER BY seq");
      expect(types.map((t) => t.type)).toEqual(['digest.rejected', 'digest.published']);

      // ---- 5. another project never sees it ------------------------------------------------------
      const theirs = buildDigest(w, { ...period, project: other });
      expect(storeLines(theirs)).toEqual([]);
      expect(theirs.headline.toLowerCase()).not.toContain('store');

      // ---- 6. a long day lists the first sentences and counts the rest --------------------------
      const t2 = stamp();
      shelf.items = Array.from({ length: 30 }, (_, i) => item(100 + i, '1.00'));
      await runDailyCatalogRecords(home, w, sites, { now: day(4) });
      await tick();
      const long = buildDigest(w, { project: shop, from: t2, to: stamp() });
      const total = latestCatalogDay(home, shop).changes as number;
      expect(total).toBe(33);
      const listed = storeLines(long);
      expect(listed.length).toBeGreaterThan(1);
      expect(listed.length).toBeLessThan(total);
      expect(listed.at(-1)).toBe(`Store: ${total - (listed.length - 1)} more changes are in the day's record [q:store_changes]`);
      expect(long.headline).toContain(`${total} store changes`);
      expect(checkDigest(w, long).ok).toBe(true);
    } finally {
      s.close();
    }
  });
});
