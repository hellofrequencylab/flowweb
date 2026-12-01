// Probe for FW-C-196 (reading a Shopify store's products and prices): `pnpm probe adapters/shopify-catalog`.
// Tier 0.
// Surfaces: createShopifyCatalog, SHOPIFY_TOKEN_HEADER and recordCatalogDay exported by
// packages/adapters/src/index.ts, run against a stand-in for a store's Admin API held in this file
// (an in-process fetch; no network, no real store).
// Proves:
//   1. The reader only reads: every request is a POST to that store's own Admin API address, carries
//      a query and never a mutation, forbids redirects, and it pages through every variant.
//   2. The token travels only in the header, never in the address, the body or an error message; a
//      token that can change the store is refused before any product is read.
//   3. A page that fails part way fails the whole reading, so the daily record keeps nothing for that
//      day and a half-read catalog is never taken for removed products.
//   4. Through the daily record, a price changed in the store shows the next day with both values
//      and the store's currency.
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  createShopifyCatalog,
  recordCatalogDay,
  SHOPIFY_TOKEN_HEADER,
} from '../../packages/adapters/src/index.ts';

const STORE = 'probe-store.myshopify.com';
const TOKEN = 'shpat_probe00000000000000000000000';

interface Variant {
  id: string;
  title: string;
  sku: string | null;
  price: string;
  compareAtPrice: string | null;
  product: { id: string; title: string; status: string };
}
const variant = (p: number, v: number, price: string, title = `Product ${p}`, status = 'ACTIVE'): Variant => ({
  id: `gid://shopify/ProductVariant/${String(p * 100 + v).padStart(8, '0')}`,
  title: `Option ${v}`,
  sku: `SKU-${p}-${v}`,
  price,
  compareAtPrice: null,
  product: { id: `gid://shopify/Product/${String(p).padStart(6, '0')}`, title, status },
});

/** A stand-in store: answers the scopes question and pages variants `pageSize` at a time. */
function fakeStore(opts: { scopes?: string[]; pageSize?: number; failOnPage?: number } = {}) {
  const store = { variants: [] as Variant[] };
  const requests: { url: string; headers: Record<string, string>; body: string; redirect: string; method: string }[] = [];
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body: string; redirect: string }) => {
    requests.push({ url, ...init });
    const reply = (status: number, body: unknown) => ({ status, text: async () => JSON.stringify(body) });
    if (init.headers[SHOPIFY_TOKEN_HEADER] !== TOKEN) return reply(401, { errors: `bad token ${init.headers[SHOPIFY_TOKEN_HEADER]}` });
    const { query, variables } = JSON.parse(init.body) as { query: string; variables: { after?: string | null } };
    if (/\bmutation\b/.test(query)) return reply(200, { errors: [{ message: 'mutations are not served here' }] });
    if (query.includes('accessScopes'))
      return reply(200, {
        data: {
          currentAppInstallation: { accessScopes: (opts.scopes ?? ['read_products']).map((handle) => ({ handle })) },
          shop: { currencyCode: 'USD' },
        },
      });
    const size = opts.pageSize ?? 100;
    const start = variables.after ? Number(variables.after) : 0;
    if (opts.failOnPage !== undefined && start / size === opts.failOnPage) return reply(502, 'bad gateway');
    const nodes = store.variants.slice(start, start + size);
    const more = start + size < store.variants.length;
    return reply(200, {
      data: { productVariants: { pageInfo: { hasNextPage: more, endCursor: more ? String(start + size) : null }, nodes } },
    });
  };
  return { store, requests, fetch };
}

const day = (d: string) => () => new Date(`${d}T09:00:00Z`);
const recordsDir = () => mkdtempSync(join(tmpdir(), 'fw-catalog-probe-'));
const reader = (s: ReturnType<typeof fakeStore>, token = TOKEN) =>
  createShopifyCatalog({ store: STORE, token, fetch: s.fetch, sleep: async () => {} });

describe('Shopify catalog reader (FW-C-196)', () => {
  test('1. the reader only reads, from the store itself, and reads every page', async () => {
    const s = fakeStore({ pageSize: 100 });
    for (let p = 1; p <= 130; p++) for (let v = 1; v <= 2; v++) s.store.variants.push(variant(p, v, '1.00'));
    const catalog = await reader(s).readCatalog();
    expect(catalog.products).toHaveLength(130);
    expect(catalog.products.reduce((n, p) => n + p.variants.length, 0)).toBe(260);
    expect(s.requests.length).toBe(4); // one scopes question, three pages
    for (const r of s.requests) {
      expect(r.method).toBe('POST');
      expect(r.url).toMatch(new RegExp(`^https://${STORE.replace(/\./g, '\\.')}/admin/api/\\d{4}-\\d{2}/graphql\\.json$`));
      expect(r.redirect).toBe('error');
      const { query } = JSON.parse(r.body) as { query: string };
      expect(query.trimStart().startsWith('query')).toBe(true);
      expect(query).not.toMatch(/\bmutation\b/i);
    }
  });

  test('2. the token stays in the header, and a token that can write is refused', async () => {
    const s = fakeStore();
    s.store.variants = [variant(1, 1, '1.00')];
    await reader(s).readCatalog();
    for (const r of s.requests) {
      expect(r.headers[SHOPIFY_TOKEN_HEADER]).toBe(TOKEN);
      expect(r.url).not.toContain(TOKEN);
      expect(r.body).not.toContain(TOKEN);
    }
    const wrong = fakeStore();
    const badToken = `${TOKEN}x`;
    const err = await reader(wrong, badToken).readCatalog().catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain(badToken);

    const powerful = fakeStore({ scopes: ['read_products', 'write_products'] });
    powerful.store.variants = [variant(1, 1, '1.00')];
    await expect(reader(powerful).readCatalog()).rejects.toThrow(/write_products/);
    expect(powerful.requests).toHaveLength(1); // refused before any product was read
  });

  test('3. a page that fails part way fails the whole reading and nothing is recorded', async () => {
    const s = fakeStore({ pageSize: 2, failOnPage: 1 });
    s.store.variants = [variant(1, 1, '1.00'), variant(2, 1, '1.00'), variant(3, 1, '1.00'), variant(4, 1, '1.00')];
    await expect(reader(s).readCatalog()).rejects.toMatchObject({ code: 'SITE_PLATFORM' });
    const dir = recordsDir();
    await expect(recordCatalogDay({ reader: reader(s), dir, now: day('2026-12-01') })).rejects.toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });

  test('4. a price changed in the store shows in the next day\'s record', async () => {
    const s = fakeStore();
    s.store.variants = [variant(1, 1, '49.00'), variant(2, 1, '10.00')];
    const dir = recordsDir();
    await recordCatalogDay({ reader: reader(s), dir, now: day('2026-12-01') });
    s.store.variants = [variant(1, 1, '39.00'), variant(2, 1, '10.00', 'Product 2', 'DRAFT')];
    const next = await recordCatalogDay({ reader: reader(s), dir, now: day('2026-12-02') });
    if (next.status !== 'recorded') throw new Error(`second day was ${next.status}`);
    expect(next.record.platform).toBe(`Shopify (${STORE})`);
    expect(next.summary).toEqual([
      'Price of "Product 1" (Option 1) changed from 49.00 USD to 39.00 USD',
      'Status of "Product 2" changed from active to draft',
    ]);
  });
});
