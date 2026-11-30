// Probe for FW-C-197 (fwd keeps the daily product and price record for connected sites):
// `pnpm probe runtime/site-catalog-daily`. Tier 0.
// Surfaces: `fw site connect --catalog-credential` and `fw site show` (packages/cli);
// connectedCatalogSites and runDailyCatalogRecords exported by packages/daemon/src/index.ts;
// createCoreClient().backup / restore / doctor. The store's Admin API is a stand-in: this file
// replaces the global fetch, so nothing reaches a network or a real store.
// Proves:
//   1. fw site connect saves a second handle for the product record, refuses a secret in its place
//      and refuses the site's own handle; a connection without one is saved exactly as before.
//   2. Only a site with that handle is read. The daily run keeps one record under
//      $FW_HOME/sites/<project id>/catalog/ and one event; a second run the same day adds neither.
//   3. The next day's event says what changed, in plain words, and the record is chained to the
//      day before.
//   4. A site that fails is reported as one event without its secret, writes nothing, and does not
//      stop the others. A site whose secret is missing fails alone the same way.
//   5. Nothing but queries is ever sent, and only to the connected store's own address.
//   6. fw backup carries the records and fw restore puts them back; a record alone does not make
//      fw doctor say the home was backed up.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test, vi } from 'vitest';
import {
  connectedCatalogSites,
  createCoreClient,
  runDailyCatalogRecords,
} from '../../packages/daemon/src/index.ts';
import { openStore } from '../../packages/eventlog/src/index.ts';
import { dbPath, fw, fwJson } from '../c0/_lib.mjs';

process.env.FW_VENDOR = 'fake'; // credentials come from $FW_HOME/creds, never the Owner's keychain
const STORE = 'probe-store.myshopify.com';
const THEME_HANDLE = 'crd_probestore';
const CATALOG_HANDLE = 'crd_probecatalog';
const TOKEN = 'shpat_probe22222222222222222222222';
const DAY1 = new Date('2026-12-01T09:00:00Z');
const DAY2 = new Date('2026-12-02T09:00:00Z');

const tmp = mkdtempSync(join(tmpdir(), 'fw-catalog-daily-'));
const home = join(tmp, 'home');
const env = { FW_VENDOR: 'fake' };
const connect = (project: string, site: string, extra: string[] = []) => [
  'site', 'connect', project, '--platform', 'shopify', '--site', site, '--credential', THEME_HANDLE, ...extra,
];

/** The stand-in store behind the global fetch. */
const store = { prices: { 1: '49.00', 2: '10.00' } as Record<number, string>, down: false };
const requests: { url: string; query: string; token: string | undefined }[] = [];
vi.stubGlobal('fetch', async (url: string, init: { headers: Record<string, string>; body: string }) => {
  const { query } = JSON.parse(init.body) as { query: string };
  const token = init.headers['X-Shopify-Access-Token'];
  requests.push({ url: String(url), query, token });
  const reply = (status: number, body: unknown) => ({ status, text: async () => JSON.stringify(body) });
  if (store.down) return reply(500, `upstream failure while serving token ${token}`);
  if (/\bmutation\b/i.test(query)) return reply(200, { errors: [{ message: 'no mutations here' }] });
  if (query.includes('accessScopes'))
    return reply(200, {
      data: { currentAppInstallation: { accessScopes: [{ handle: 'read_products' }] }, shop: { currencyCode: 'USD' } },
    });
  const nodes = Object.entries(store.prices).map(([p, price]) => ({
    id: `gid://shopify/ProductVariant/${p}01`,
    title: 'Default',
    sku: `SKU-${p}`,
    price,
    compareAtPrice: null,
    product: { id: `gid://shopify/Product/${p}`, title: `Product ${p}`, status: 'ACTIVE' },
  }));
  return reply(200, { data: { productVariants: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } });
});
afterAll(() => vi.unstubAllGlobals());

const open = () => openStore({ path: dbPath(home), lockPath: join(home, 'fwd.lock') });
const events = (s: ReturnType<typeof open>) =>
  s
    .reader()
    .all<{ type: string; payload: string }>(
      "SELECT type, payload FROM events WHERE actor_id = 'fw.site_catalog' ORDER BY seq",
    )
    .map((r) => ({ type: r.type, ...(JSON.parse(r.payload) as Record<string, unknown>) }));
let shopId = '';

describe('FW-C-197 fwd keeps the daily product and price record', () => {
  test('1. fw site connect saves the second handle and refuses a secret or the same handle', () => {
    for (const p of ['shop', 'plain']) expect(fwJson(['project', 'add', p], { home, env }).status).toBe(0);
    expect(fw(connect('shop', STORE, ['--catalog-credential', TOKEN]), { home, env }).status).not.toBe(0);
    expect(fw(connect('shop', STORE, ['--catalog-credential', THEME_HANDLE]), { home, env }).status).not.toBe(0);
    expect(fwJson(['site', 'show', 'shop'], { home, env }).json.connection).toBeNull();
    expect(readFileSync(dbPath(home)).includes(Buffer.from(TOKEN))).toBe(false);

    const r = fwJson(connect('shop', STORE, ['--catalog-credential', CATALOG_HANDLE]), { home, env });
    expect(r.status).toBe(0);
    expect(r.json.connection).toMatchObject({ credential: THEME_HANDLE, catalog_credential: CATALOG_HANDLE });
    expect(fwJson(['site', 'show', 'shop'], { home, env }).json.connection.catalog_credential).toBe(CATALOG_HANDLE);
    shopId = r.json.project_id;

    const plain = fwJson(connect('plain', 'plain-store.myshopify.com'), { home, env });
    expect(plain.status).toBe(0);
    expect(Object.keys(plain.json.connection).sort()).toEqual(
      ['connected_at', 'credential', 'owned_paths', 'platform', 'repo_url', 'site'],
    );
  });

  test('2. only the site with the handle is read; one record and one event a day', async () => {
    mkdirSync(join(home, 'creds'), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, 'creds', CATALOG_HANDLE), TOKEN, { mode: 0o600 });
    chmodSync(join(home, 'creds', CATALOG_HANDLE), 0o600);
    const s = open();
    try {
      const sites = connectedCatalogSites(s.reader(), home);
      expect(sites.map((x) => x.site_id)).toEqual([shopId]);
      const [out] = await runDailyCatalogRecords(home, s.writer!, sites, { now: DAY1 });
      expect(out).toMatchObject({ site_id: shopId, day: '2026-12-01', status: 'recorded', changes: 0 });
      const dir = join(home, 'sites', shopId, 'catalog');
      expect(readdirSync(dir)).toEqual(['2026-12-01.json']);
      const day1 = readFileSync(join(dir, '2026-12-01.json'), 'utf8');
      expect(JSON.parse(day1).catalog.products).toHaveLength(2);
      expect(day1).not.toContain(TOKEN);
      expect(events(s)).toHaveLength(1);
      expect(events(s)[0]).toMatchObject({
        type: 'system.backup_completed',
        kind: 'site_catalog',
        site_id: shopId,
        day: '2026-12-01',
        products: 2,
        changes: 0,
      });

      store.prices[1] = '45.00'; // changed later the same day: caught tomorrow, today's record stands
      const [again] = await runDailyCatalogRecords(home, s.writer!, connectedCatalogSites(s.reader(), home), { now: DAY1 });
      expect(again?.status).toBe('already_recorded');
      expect(readFileSync(join(dir, '2026-12-01.json'), 'utf8')).toBe(day1);
      expect(events(s)).toHaveLength(1);
    } finally {
      s.close();
    }
  });

  test('3. the next day says what changed, in plain words', async () => {
    store.prices[1] = '39.00';
    const s = open();
    try {
      const [out] = await runDailyCatalogRecords(home, s.writer!, connectedCatalogSites(s.reader(), home), { now: DAY2 });
      expect(out).toMatchObject({ status: 'recorded', changes: 1 });
      const ev = events(s).at(-1)!;
      expect(ev).toMatchObject({ kind: 'site_catalog', day: '2026-12-02', changes: 1, compared_with: '2026-12-01' });
      expect(ev.summary).toEqual(['Price of "Product 1" (Default) changed from 49.00 USD to 39.00 USD']);
      const rec = JSON.parse(readFileSync(join(home, 'sites', shopId, 'catalog', '2026-12-02.json'), 'utf8'));
      expect(rec.previous.date).toBe('2026-12-01');
      expect(rec.previous.record_hash).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      s.close();
    }
  });

  test('4. a failing site is reported without its secret and does not stop the others', async () => {
    const day3 = new Date('2026-12-03T09:00:00Z');
    const s = open();
    try {
      const real = connectedCatalogSites(s.reader(), home);
      const other = {
        site_id: 'other',
        open: () => ({ name: 'other store', readCatalog: async () => ({ currency: 'USD', products: [] }) }),
      };
      const missing = { ...real[0]!, site_id: 'nosecret', open: () => connectedCatalogSitesWithout(s)[0]!.open() };
      store.down = true;
      const out = await runDailyCatalogRecords(home, s.writer!, [real[0]!, missing, other], { now: day3 });
      store.down = false;
      expect(out.map((o) => o.status)).toEqual(['failed', 'failed', 'recorded']);
      expect(existsSync(join(home, 'sites', shopId, 'catalog', '2026-12-03.json'))).toBe(false);
      expect(existsSync(join(home, 'sites', 'other', 'catalog', '2026-12-03.json'))).toBe(true);
      const failed = events(s).filter((e) => e.type === 'system.health_degraded');
      expect(failed.map((e) => e.site_id)).toEqual([shopId, 'nosecret']);
      for (const e of failed) expect(e).toMatchObject({ component: 'site_catalog', day: '2026-12-03' });
      expect(String(failed[1]!.detail)).toMatch(/not set/);
      expect(JSON.stringify(events(s))).not.toContain(TOKEN);
      expect(JSON.stringify(out)).not.toContain(TOKEN);
    } finally {
      s.close();
    }
  });

  test('5. only queries were ever sent, and only to the connected store', () => {
    expect(requests.length).toBeGreaterThan(4);
    for (const r of requests) {
      expect(r.url).toMatch(/^https:\/\/probe-store\.myshopify\.com\/admin\/api\/\d{4}-\d{2}\/graphql\.json$/);
      expect(r.query.trimStart().startsWith('query')).toBe(true);
      expect(r.query).not.toMatch(/\bmutation\b/i);
      expect(r.token).toBe(TOKEN);
    }
  });

  test('6. fw backup carries the records, fw restore puts them back, doctor is not fooled', async () => {
    const client = createCoreClient({ home, repoDir: tmp });
    const out = join(tmp, 'b', 'fw-backup.tar');
    try {
      expect((await client.doctor()).checks.find((c) => c.name === 'last_backup')?.status).toBe('warn');
      await client.backup(out);
    } finally {
      client.close();
    }
    const fresh = join(tmp, 'fresh');
    const c2 = createCoreClient({ home: fresh, repoDir: tmp });
    try {
      await c2.restore(out);
    } finally {
      c2.close();
    }
    const dir = join('sites', shopId, 'catalog');
    expect(readdirSync(join(fresh, dir)).sort()).toEqual(['2026-12-01.json', '2026-12-02.json']);
    expect(readFileSync(join(fresh, dir, '2026-12-02.json'), 'utf8')).toBe(
      readFileSync(join(home, dir, '2026-12-02.json'), 'utf8'),
    );
    expect(existsSync(join(fresh, 'creds'))).toBe(false);
  });
});

/** The connected sites as fwd would open them from a home that holds no secrets. */
function connectedCatalogSitesWithout(s: ReturnType<typeof open>) {
  const bare = join(tmp, 'no-creds-home');
  mkdirSync(bare, { recursive: true });
  return connectedCatalogSites(s.reader(), bare);
}
