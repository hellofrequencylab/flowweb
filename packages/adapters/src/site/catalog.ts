// FW-C-184: a daily record of what a site sells and for how much. The site port (types.ts) covers how
// the site looks; products and prices are edited in the platform's own admin and go live the moment
// they are saved, so FlowWeb cannot hold them behind an approval. What it can do is read them once a
// day, keep every day's reading, and say in plain words what changed since the last one.
//
// Rules held here, whatever the platform:
//   1. Read only. A CatalogReader has one method and it reads; there is no write in the port.
//   2. A day's record is written once and never replaced or removed. A second run on the same day
//      returns the first record.
//   3. Each record carries the hash of the record before it, so a changed or missing day shows.
//   4. A reading that fails records nothing, so a half-read catalog is never taken for removed products.
// Every outcome (recorded, already recorded, not offered, failed) is reported through onEvent.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface CatalogVariant {
  id: string;
  title: string;
  sku: string | null;
  /** Decimal text exactly as the platform gives it, e.g. "49.00". */
  price: string;
  compare_at_price: string | null;
}

export interface CatalogProduct {
  id: string;
  title: string;
  /** The platform's own word for whether it is on sale, e.g. "active", "draft". */
  status: string;
  variants: CatalogVariant[];
}

export interface Catalog {
  /** Currency of every price, e.g. "USD"; null when the platform does not say. */
  currency: string | null;
  products: CatalogProduct[];
}

/** What a vendor adapter implements when its platform lets products and prices be read. */
export interface CatalogReader {
  readonly name: string;
  readCatalog(): Promise<Catalog>;
}

export interface CatalogChange {
  kind: 'added' | 'removed' | 'changed';
  product_id: string;
  product: string;
  /** Present when the change is to one variant and not the whole product. */
  variant_id?: string;
  variant?: string;
  /** For 'changed': which fact, and its value before and after. */
  field?: 'title' | 'status' | 'sku' | 'price' | 'compare_at_price';
  from?: string | null;
  to?: string | null;
}

export interface CatalogRecord {
  format: 1;
  /** The day this record is for, YYYY-MM-DD (UTC). */
  date: string;
  taken_at: string;
  platform: string;
  /** The earlier record this one was compared with; null on the first day. */
  previous: { date: string; record_hash: string } | null;
  catalog_hash: string;
  changes: CatalogChange[];
  catalog: Catalog;
}

export interface CatalogEvent {
  type: 'catalog.recorded' | 'catalog.already_recorded' | 'catalog.not_offered' | 'catalog.failed';
  platform: string | null;
  date: string;
  detail: string;
}

export type CatalogDayResult =
  | { status: 'recorded' | 'already_recorded'; record: CatalogRecord; path: string; summary: string[] }
  | { status: 'not_offered' };

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The same catalog in a fixed order, so two readings of an unchanged store are byte for byte equal. */
export function normalizeCatalog(c: Catalog): Catalog {
  return {
    currency: c.currency,
    products: [...c.products].sort(byId).map((p) => ({
      id: p.id,
      title: p.title,
      status: p.status,
      variants: [...p.variants].sort(byId).map((v) => ({
        id: v.id,
        title: v.title,
        sku: v.sku,
        price: v.price,
        compare_at_price: v.compare_at_price,
      })),
    })),
  };
}

export const catalogHash = (c: Catalog): string => sha(JSON.stringify(normalizeCatalog(c)));

/** Every difference between two readings: products and variants added or removed, and changed facts. */
export function diffCatalog(before: Catalog, after: Catalog): CatalogChange[] {
  const out: CatalogChange[] = [];
  const was = new Map(before.products.map((p) => [p.id, p]));
  const now = new Map(after.products.map((p) => [p.id, p]));
  for (const p of [...after.products].sort(byId)) {
    const old = was.get(p.id);
    const base = { product_id: p.id, product: p.title };
    if (!old) {
      out.push({ kind: 'added', ...base });
      continue;
    }
    for (const field of ['title', 'status'] as const)
      if (old[field] !== p[field])
        out.push({ kind: 'changed', ...base, field, from: old[field], to: p[field] });
    const oldV = new Map(old.variants.map((v) => [v.id, v]));
    for (const v of [...p.variants].sort(byId)) {
      const ov = oldV.get(v.id);
      const vb = { ...base, variant_id: v.id, variant: v.title };
      if (!ov) out.push({ kind: 'added', ...vb, to: v.price });
      else
        for (const field of ['title', 'sku', 'price', 'compare_at_price'] as const)
          if (ov[field] !== v[field])
            out.push({ kind: 'changed', ...vb, field, from: ov[field], to: v[field] });
    }
    const kept = new Set(p.variants.map((v) => v.id));
    for (const ov of [...old.variants].sort(byId))
      if (!kept.has(ov.id))
        out.push({ kind: 'removed', ...base, variant_id: ov.id, variant: ov.title, from: ov.price });
  }
  for (const old of [...before.products].sort(byId))
    if (!now.has(old.id)) out.push({ kind: 'removed', product_id: old.id, product: old.title });
  return out;
}

const FIELD_WORDS = {
  title: 'Name',
  status: 'Status',
  sku: 'SKU',
  price: 'Price',
  compare_at_price: 'Compare-at price',
} as const;

/** One change as a sentence a store owner can read. */
export function describeCatalogChange(c: CatalogChange, currency: string | null = null): string {
  const money = c.field === 'price' || c.field === 'compare_at_price' || c.kind !== 'changed';
  const val = (v: string | null | undefined) =>
    v === null || v === undefined ? 'none' : money && currency ? `${v} ${currency}` : v;
  const what = c.variant_id ? `"${c.product}" (${c.variant})` : `"${c.product}"`;
  if (c.kind === 'changed')
    return `${FIELD_WORDS[c.field!]} of ${what} changed from ${val(c.from)} to ${val(c.to)}`;
  const thing = c.variant_id ? 'Option' : 'Product';
  const price = c.variant_id ? ` at ${val(c.kind === 'added' ? c.to : c.from)}` : '';
  return `${thing} ${what} was ${c.kind}${price}`;
}

export interface RecordCatalogOptions {
  /** The platform's reader, or null when the platform offers no way to read products. */
  reader: CatalogReader | null;
  /** Where this site's records are kept, one file per day. Created when missing. */
  dir: string;
  now?: () => Date;
  onEvent?: (e: CatalogEvent) => void;
}

const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.json$/;

/** Reads the catalog and keeps today's record, compared with the most recent earlier day. */
export async function recordCatalogDay(o: RecordCatalogOptions): Promise<CatalogDayResult> {
  const at = (o.now ?? (() => new Date()))();
  const date = at.toISOString().slice(0, 10);
  const emit = (type: CatalogEvent['type'], detail: string) =>
    o.onEvent?.({ type, platform: o.reader?.name ?? null, date, detail });
  if (!o.reader) {
    emit('catalog.not_offered', 'this platform offers no way to read products and prices');
    return { status: 'not_offered' };
  }
  mkdirSync(o.dir, { recursive: true });
  const path = join(o.dir, `${date}.json`);
  const load = (file: string) => {
    const text = readFileSync(join(o.dir, file), 'utf8');
    return { record: JSON.parse(text) as CatalogRecord, record_hash: sha(text) };
  };
  const summarize = (r: CatalogRecord) => r.changes.map((c) => describeCatalogChange(c, r.catalog.currency));
  const days = readdirSync(o.dir)
    .filter((f) => DAY_FILE.test(f))
    .sort();
  if (days.includes(`${date}.json`)) {
    const { record } = load(`${date}.json`);
    emit('catalog.already_recorded', `${date} was recorded at ${record.taken_at}; left as it is`);
    return { status: 'already_recorded', record, path, summary: summarize(record) };
  }
  let catalog: Catalog;
  try {
    catalog = normalizeCatalog(await o.reader.readCatalog());
  } catch (e) {
    emit('catalog.failed', `nothing recorded: ${(e as Error).message}`);
    throw e;
  }
  const lastDay = days.filter((f) => f < `${date}.json`).at(-1);
  const last = lastDay ? load(lastDay) : null;
  const record: CatalogRecord = {
    format: 1,
    date,
    taken_at: at.toISOString(),
    platform: o.reader.name,
    previous: last ? { date: last.record.date, record_hash: last.record_hash } : null,
    catalog_hash: catalogHash(catalog),
    changes: last ? diffCatalog(last.record.catalog, catalog) : [],
    catalog,
  };
  // 'wx' fails if the file appeared meanwhile, so two runs can never replace each other's record.
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
  const n = catalog.products.length;
  emit(
    'catalog.recorded',
    `${n} products, ${record.changes.length} changes since ${last?.record.date ?? 'the start'}`,
  );
  return { status: 'recorded', record, path, summary: summarize(record) };
}
