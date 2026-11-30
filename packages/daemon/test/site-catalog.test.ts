// FW-C-197: fwd keeping the daily product and price record beside the site snapshot.
import { existsSync, readdirSync } from 'node:fs';
import { type Catalog, openCatalogReader } from '@fw/adapters';
import type { Reader } from '@fw/eventlog';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { type Daemon, startDaemon } from '../src/daemon.ts';
import {
  CATALOG_EVENT_LINES,
  catalogDir,
  connectedCatalogSites,
  runDailyCatalogRecords,
} from '../src/runtime/site-catalog.ts';
import { tempDir } from './git-fixtures.ts';

let tmp: ReturnType<typeof tempDir>;
let d: Daemon | undefined;
beforeEach(() => {
  tmp = tempDir();
});
afterEach(async () => {
  await d?.stop();
  d = undefined;
  tmp.cleanup();
});

const catalog = (n: number, price = '1.00'): Catalog => ({
  currency: 'USD',
  products: Array.from({ length: n }, (_, i) => ({
    id: `p${i}`,
    title: `P${i}`,
    status: 'active',
    variants: [{ id: `v${i}`, title: 'Default', sku: null, price, compare_at_price: null }],
  })),
});
const site = (get: () => Catalog) => ({
  site_id: 'shop',
  open: () => ({ name: 'unit store', readCatalog: async () => get() }),
});

describe('daily catalog records', () => {
  test('fwd records each site on the snapshot timer, once a day', async () => {
    d = await startDaemon({
      fwHome: tmp.path,
      port: 0,
      log: () => {},
      snapshotSites: async () => [],
      catalogSites: async () => [site(() => catalog(2))],
      siteSnapshotCheckMs: 25,
    });
    const today = `${new Date().toISOString().slice(0, 10)}.json`;
    await expect
      .poll(() => existsSync(catalogDir(tmp.path, 'shop')) && readdirSync(catalogDir(tmp.path, 'shop')), {
        timeout: 5_000,
      })
      .toEqual([today]);
    await new Promise((r) => setTimeout(r, 120)); // several more checks the same day
    const row = d.writer.get<{ n: number }>(
      "SELECT count(*) AS n FROM events WHERE actor_id = 'fw.site_catalog'",
    );
    expect(row?.n).toBe(1);
  });

  test('an event carries at most a screenful of changes; the record keeps them all', async () => {
    d = await startDaemon({ fwHome: tmp.path, port: 0, log: () => {}, snapshotSites: async () => [] });
    let price = '1.00';
    const s = [site(() => catalog(CATALOG_EVENT_LINES + 5, price))];
    await runDailyCatalogRecords(tmp.path, d.writer, s, { now: new Date('2026-12-01T00:00:00Z') });
    price = '2.00';
    const [out] = await runDailyCatalogRecords(tmp.path, d.writer, s, {
      now: new Date('2026-12-02T00:00:00Z'),
    });
    expect(out?.changes).toBe(CATALOG_EVENT_LINES + 5);
    const ev = d.writer.all<{ payload: string }>(
      "SELECT payload FROM events WHERE actor_id = 'fw.site_catalog' ORDER BY seq",
    );
    const last = JSON.parse(ev.at(-1)!.payload) as { changes: number; summary: string[] };
    expect(last.changes).toBe(CATALOG_EVENT_LINES + 5);
    expect(last.summary).toHaveLength(CATALOG_EVENT_LINES);
  });

  test('a platform with no reader is skipped quietly, and a bad site id fails only that site', async () => {
    d = await startDaemon({ fwHome: tmp.path, port: 0, log: () => {}, snapshotSites: async () => [] });
    expect(openCatalogReader('nowhere', { site: 'x.example', secret: 's' })).toBeNull();
    const out = await runDailyCatalogRecords(tmp.path, d.writer, [
      { site_id: 'none', open: () => null },
      { ...site(() => catalog(1)), site_id: '../escape' },
    ]);
    expect(out.map((o) => o.status)).toEqual(['not_offered', 'failed']);
    expect(out[1]?.error).toMatch(/site id/);
    expect(existsSync(catalogDir(tmp.path, 'none'))).toBe(false);
  });

  test('only connections that name a catalog credential are listed', () => {
    const base = { platform: 'nowhere', site: 'x.example', credential: 'crd_theme0001', owned_paths: [] };
    const map = { prj_a: base, prj_b: { ...base, catalog_credential: 'crd_missing0002' } };
    const reader = { get: () => ({ value: JSON.stringify(map) }) } as unknown as Reader;
    const sites = connectedCatalogSites(reader, tmp.path);
    expect(sites.map((s) => s.site_id)).toEqual(['prj_b']);
    expect(() => sites[0]?.open()).toThrow(/crd_missing0002/);
  });
});
