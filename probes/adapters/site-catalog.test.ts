// Probe for FW-C-184 (a daily record of product and price changes): `pnpm probe adapters/site-catalog`.
// Tier 0.
// Surfaces: recordCatalogDay and the Catalog types exported by packages/adapters/src/index.ts, run
// against a stand-in reader held in this file (no network, no real store).
// Proves:
//   1. The first day records the catalog with no changes; the next day names exactly what changed
//      (a price, a status, a new product, a removed product) with the values before and after, in
//      plain words; an unchanged day records no changes.
//   2. A day's record is written once: a second run the same day returns the first record and no
//      earlier file changes or disappears; each record carries the hash of the one before it.
//   3. The record only reads: the one thing it ever calls on a platform's reader is readCatalog.
//   4. A reading that fails records nothing, so a half-read catalog is never taken for removed
//      products; a platform with no reader is reported as not offered and nothing is written.
//   5. Every outcome is reported as an event: recorded, already recorded, failed, not offered.
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  type Catalog,
  type CatalogEvent,
  type CatalogReader,
  recordCatalogDay,
} from '../../packages/adapters/src/index.ts';

type Row = [product: number, option: number, price: string, status?: string];
/** A catalog from short rows; products and options arrive in the order given. */
function catalog(rows: Row[]): Catalog {
  const products = new Map<number, Catalog['products'][number]>();
  for (const [p, v, price, status = 'active'] of rows) {
    if (!products.has(p)) products.set(p, { id: `product-${p}`, title: `Product ${p}`, status, variants: [] });
    products.get(p)!.variants.push({ id: `option-${p}-${v}`, title: `Option ${v}`, sku: `SKU-${p}-${v}`, price, compare_at_price: null });
  }
  return { currency: 'USD', products: [...products.values()] };
}

/** A stand-in store. `touched` lists every property the record asked the reader for. */
function fakeStore(rows: Row[] = []) {
  const state = { rows, fail: false };
  const touched: string[] = [];
  const target: CatalogReader = {
    name: 'probe store',
    async readCatalog() {
      if (state.fail) throw new Error('the store stopped answering half way');
      return catalog(state.rows);
    },
  };
  const reader = new Proxy(target, {
    get(t, key, r) {
      touched.push(String(key));
      return Reflect.get(t, key, r);
    },
  });
  return { state, touched, reader };
}

const day = (d: string) => () => new Date(`${d}T09:00:00Z`);
const recordsDir = () => mkdtempSync(join(tmpdir(), 'fw-catalog-probe-'));

describe('daily record of product and price changes (FW-C-184)', () => {
  test('1. the first day has no changes; the next day names exactly what changed', async () => {
    const s = fakeStore([[1, 1, '49.00'], [1, 2, '59.00'], [2, 1, '10.00'], [3, 1, '5.00']]);
    const dir = recordsDir();
    const first = await recordCatalogDay({ reader: s.reader, dir, now: day('2026-12-01') });
    if (first.status !== 'recorded') throw new Error(`first day was ${first.status}`);
    expect(first.record.changes).toEqual([]);
    expect(first.record.previous).toBeNull();
    expect(first.record.catalog.products).toHaveLength(3);

    // a price cut, a product taken off sale, a new product, and product 3 gone; order shuffled too
    s.state.rows = [[4, 1, '99.00'], [2, 1, '10.00', 'draft'], [1, 2, '59.00'], [1, 1, '39.00']];
    const second = await recordCatalogDay({ reader: s.reader, dir, now: day('2026-12-02') });
    if (second.status !== 'recorded') throw new Error(`second day was ${second.status}`);
    const changes = second.record.changes;
    expect(changes).toHaveLength(4);
    expect(changes).toContainEqual(
      expect.objectContaining({ kind: 'changed', field: 'price', from: '49.00', to: '39.00', product: 'Product 1', variant: 'Option 1' }),
    );
    expect(changes).toContainEqual(expect.objectContaining({ kind: 'changed', field: 'status', from: 'active', to: 'draft' }));
    expect(changes).toContainEqual(expect.objectContaining({ kind: 'added', product: 'Product 4' }));
    expect(changes).toContainEqual(expect.objectContaining({ kind: 'removed', product: 'Product 3' }));
    expect([...second.summary].sort()).toEqual([
      'Price of "Product 1" (Option 1) changed from 49.00 USD to 39.00 USD',
      'Product "Product 3" was removed',
      'Product "Product 4" was added',
      'Status of "Product 2" changed from active to draft',
    ]);

    const third = await recordCatalogDay({ reader: s.reader, dir, now: day('2026-12-03') });
    if (third.status !== 'recorded') throw new Error(`third day was ${third.status}`);
    expect(third.record.changes).toEqual([]);
    expect(third.record.catalog_hash).toBe(second.record.catalog_hash);
  });

  test('2. a day is written once, nothing earlier changes, and records are chained', async () => {
    const s = fakeStore([[1, 1, '49.00']]);
    const dir = recordsDir();
    await recordCatalogDay({ reader: s.reader, dir, now: day('2026-12-01') });
    const day1 = readFileSync(join(dir, '2026-12-01.json'), 'utf8');

    s.state.rows = [[1, 1, '45.00']];
    const again = await recordCatalogDay({ reader: s.reader, dir, now: () => new Date('2026-12-01T23:00:00Z') });
    expect(again.status).toBe('already_recorded');
    expect(readFileSync(join(dir, '2026-12-01.json'), 'utf8')).toBe(day1);

    const next = await recordCatalogDay({ reader: s.reader, dir, now: day('2026-12-02') });
    if (next.status !== 'recorded') throw new Error(`next day was ${next.status}`);
    expect(next.record.previous).toEqual({
      date: '2026-12-01',
      record_hash: createHash('sha256').update(day1).digest('hex'),
    });
    expect(next.record.changes).toHaveLength(1); // the change missed on day one is caught the day after
    expect(readFileSync(join(dir, '2026-12-01.json'), 'utf8')).toBe(day1);
    expect(readdirSync(dir).sort()).toEqual(['2026-12-01.json', '2026-12-02.json']);
  });

  test('3. the record only ever asks a reader to read', async () => {
    const s = fakeStore([[1, 1, '49.00']]);
    const dir = recordsDir();
    await recordCatalogDay({ reader: s.reader, dir, now: day('2026-12-01') });
    await recordCatalogDay({ reader: s.reader, dir, now: day('2026-12-01') });
    await recordCatalogDay({ reader: s.reader, dir, now: day('2026-12-02') });
    expect(s.touched).toContain('readCatalog');
    expect([...new Set(s.touched)].sort()).toEqual(['name', 'readCatalog']);
  });

  test('4. a failed reading records nothing; no reader means not offered', async () => {
    const s = fakeStore([[1, 1, '49.00'], [2, 1, '10.00']]);
    const dir = recordsDir();
    await recordCatalogDay({ reader: s.reader, dir, now: day('2026-12-01') });
    s.state.fail = true;
    await expect(recordCatalogDay({ reader: s.reader, dir, now: day('2026-12-02') })).rejects.toThrow(/half way/);
    expect(readdirSync(dir)).toEqual(['2026-12-01.json']);

    const empty = recordsDir();
    const none = await recordCatalogDay({ reader: null, dir: empty, now: day('2026-12-01') });
    expect(none.status).toBe('not_offered');
    expect(readdirSync(empty)).toEqual([]);
  });

  test('5. every outcome is reported as an event', async () => {
    const s = fakeStore([[1, 1, '49.00']]);
    const dir = recordsDir();
    const events: CatalogEvent[] = [];
    const onEvent = (e: CatalogEvent) => events.push(e);
    await recordCatalogDay({ reader: s.reader, dir, now: day('2026-12-01'), onEvent });
    await recordCatalogDay({ reader: s.reader, dir, now: day('2026-12-01'), onEvent });
    s.state.fail = true;
    await recordCatalogDay({ reader: s.reader, dir, now: day('2026-12-02'), onEvent }).catch(() => {});
    await recordCatalogDay({ reader: null, dir, now: day('2026-12-02'), onEvent });
    expect(events.map((e) => e.type)).toEqual([
      'catalog.recorded',
      'catalog.already_recorded',
      'catalog.failed',
      'catalog.not_offered',
    ]);
    expect(events.every((e) => e.date && e.detail)).toBe(true);
  });
});
