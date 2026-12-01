// Probe for FW-C-206 (the client page shows the store's newest product and price changes):
// `pnpm probe sites/site-catalog-view`. Tier 0.
// Surfaces: fwd's GET /v1/sites (startDaemon from packages/daemon/src/daemon.ts, pairing off for the
// test) on a fresh FW_HOME set up with the fw CLI, with probes/adapters/_shopify-cli-stub.mjs standing
// in for the platform CLI, and records written by recordCatalogDay from packages/adapters with a
// stand-in catalog reader.
// Proves:
//   1. A site with no record yet shows catalog_changes as null.
//   2. After two days, catalog_changes names the newest day, the day it was compared with, how many
//      changes there were, and each change as a sentence (here a price change).
//   3. A damaged record shows as an error on that site, never as "no changes", and the list still answers.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { recordCatalogDay } from '../../packages/adapters/src/index.ts';
import { fwJson } from '../c0/_lib.mjs';

const PASSWORD = 'shptka_probe3333333333333333333333';
const HANDLE = 'crd_routestore';
const b64 = (s: string) => Buffer.from(s).toString('base64');
const LIVE_FILES = {
  'layout/theme.liquid': b64('<html>'),
  'templates/index.json': b64('{}'),
  'config/settings_data.json': b64('{}'),
};

const home = mkdtempSync(join(tmpdir(), 'fw-site-catalog-view-'));
const stubDir = mkdtempSync(join(tmpdir(), 'fw-site-catalog-view-stub-'));
writeFileSync(join(stubDir, 'token'), PASSWORD);
writeFileSync(
  join(stubDir, 'state.json'),
  JSON.stringify({ themes: [{ id: 301, name: 'Live theme', role: 'live', files: LIVE_FILES }] }),
);
const bin = join(stubDir, 'shopify');
writeFileSync(
  bin,
  `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, '..', 'adapters', '_shopify-cli-stub.mjs')}" "${stubDir}" "$@"\n`,
);
chmodSync(bin, 0o755);
const env = { FW_SITE_CLI_BIN: bin, FW_VENDOR: 'fake' };
const ops = () =>
  existsSync(join(stubDir, 'calls.jsonl'))
    ? readFileSync(join(stubDir, 'calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l).argv[1] as string)
    : [];
const state = () => JSON.parse(readFileSync(join(stubDir, 'state.json'), 'utf8'));

let port = 0;
let stop: (() => Promise<void>) | undefined;
const seen: string[] = [];
function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  return new Promise((ok, fail) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers: { host: `127.0.0.1:${port}`, ...(data ? { 'content-type': 'application/json' } : {}) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          seen.push(text);
          let json: unknown;
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
          ok({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.on('error', fail);
    if (data) req.write(data);
    req.end();
  });
}

let pid = '';

beforeAll(async () => {
  expect(fwJson(['project', 'add', 'shop'], { home, env }).status).toBe(0);
  expect(fwJson(['project', 'add', 'plain'], { home, env }).status).toBe(0);
  const connect = fwJson(
    [
      'site',
      'connect',
      'shop',
      '--platform',
      'shopify',
      '--site',
      'route-store.myshopify.com',
      '--credential',
      HANDLE,
      '--repo-url',
      'https://github.com/example/theme',
      '--owned',
      'config/settings_data.json',
    ],
    { home, env },
  );
  expect(connect.status, connect.stderr).toBe(0);
  mkdirSync(join(home, 'creds'), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, 'creds', HANDLE), PASSWORD, { mode: 0o600 });
  Object.assign(process.env, env);
  const { startDaemon } = await import('../../packages/daemon/src/daemon.ts');
  const d = await startDaemon({ fwHome: home, port: 0, devNoAuth: true, log: () => {} });
  port = d.port;
  stop = () => d.stop('probe done');
}, 60_000);
afterAll(async () => {
  await stop?.();
});


const catalog = (price: string) => ({
  currency: 'USD',
  products: [
    {
      id: 'p1',
      title: 'Charging locker',
      status: 'active',
      variants: [{ id: 'v1', title: 'Default', sku: 'CL-1', price, compare_at_price: null }],
    },
  ],
});
const record = (price: string, at: string) =>
  recordCatalogDay({
    reader: { name: 'stand-in', readCatalog: async () => catalog(price) },
    dir: join(home, 'sites', pid, 'catalog'),
    now: () => new Date(at),
  });
const site = async () => {
  const r = await call('GET', '/v1/sites');
  expect(r.status).toBe(200);
  return r.json.data[0];
};

describe('FW-C-206 product and price changes on the client page', () => {
  test('1. no record yet shows null', async () => {
    const s = await site();
    pid = s.id;
    expect(s.catalog_changes).toBeNull();
  });

  test('2. the newest day is shown with its changes as sentences', async () => {
    await record('49.00', '2026-12-01T06:00:00Z');
    await record('59.00', '2026-12-02T06:00:00Z');
    const c = (await site()).catalog_changes;
    expect(c).toMatchObject({ day: '2026-12-02', compared_with: '2026-12-01', changes: 1, currency: 'USD' });
    expect(c.summary).toHaveLength(1);
    expect(c.summary[0]).toMatch(/Charging locker/);
    expect(c.summary[0]).toMatch(/49\.00/);
    expect(c.summary[0]).toMatch(/59\.00/);
  });

  test('3. a damaged record is an error on the site, not "no changes"', async () => {
    writeFileSync(join(home, 'sites', pid, 'catalog', '2026-12-02.json'), '{ not json');
    const s = await site();
    expect(s.catalog_changes).toEqual({ error: expect.stringMatching(/could not be read/) });
    for (const text of seen) expect(text).not.toContain(PASSWORD);
  });
});
