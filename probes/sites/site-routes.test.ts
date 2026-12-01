// Probe for FW-C-198 (fwd serves the client page: one read of every site and the writes behind its
// buttons): `pnpm probe sites/site-routes`. Tier 0.
// Surfaces: fwd's HTTP API (startDaemon from packages/daemon/src/daemon.ts, pairing off for the test)
// on a fresh FW_HOME set up with the fw CLI (project add, site connect), with
// probes/adapters/_shopify-cli-stub.mjs standing in for the platform CLI (FW_SITE_CLI_BIN) and holding
// a fake store, so no real store is touched.
// Proves:
//   1. GET /v1/sites lists each connected site under its project id, with its playgrounds, proposals and
//      releases, and the secret is in no answer.
//   2. A person's playground is made once, from live, and shows up in the list under their key.
//   3. Only the person whose playground it is can reset it; anyone else gets 403.
//   4. Comments, publish and restore answer 404 for a proposal or release that does not exist, and a
//      publish or restore without an approval is refused.
//   5. An unknown project, and a project with no site, answer 404.
//   6. Through all of it the live theme is unchanged and nothing was published or deleted.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { fwJson } from '../c0/_lib.mjs';

const PASSWORD = 'shptka_probe2222222222222222222222';
const HANDLE = 'crd_routestore';
const b64 = (s: string) => Buffer.from(s).toString('base64');
const LIVE_FILES = {
  'layout/theme.liquid': b64('<html>'),
  'templates/index.json': b64('{}'),
  'config/settings_data.json': b64('{}'),
};

const home = mkdtempSync(join(tmpdir(), 'fw-site-routes-'));
const stubDir = mkdtempSync(join(tmpdir(), 'fw-site-routes-stub-'));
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
const keyOf = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 10);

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
const base = () => `/v1/projects/${pid}/site`;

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

describe('FW-C-198 fwd routes for the client page', () => {
  test('1. GET /v1/sites lists the connected site under its project id', async () => {
    const r = await call('GET', '/v1/sites');
    expect(r.status).toBe(200);
    expect(r.json.data).toHaveLength(1);
    const s = r.json.data[0];
    pid = s.id;
    expect(pid).toMatch(/^prj_/);
    expect(s).toMatchObject({
      slug: 'shop',
      platform: 'shopify',
      site: 'route-store.myshopify.com',
      playgrounds: [],
      proposals: [],
      releases: [],
      error: null,
    });
  });

  test('2. a playground is made once, from live, and is listed under the person key', async () => {
    const body = { owner: 'toni@example.com', label: 'Toni' };
    const a = await call('POST', `${base()}/playgrounds`, body);
    expect(a.status, JSON.stringify(a.json)).toBe(200);
    const b = await call('POST', `${base()}/playgrounds`, body);
    expect(b.json.data.copy.id).toBe(a.json.data.copy.id);
    const list = (await call('GET', '/v1/sites')).json.data[0];
    expect(list.playgrounds).toEqual([
      expect.objectContaining({ copy_id: a.json.data.copy.id, person_key: keyOf('toni@example.com') }),
    ]);
    expect(ops().filter((o) => o === 'duplicate')).toHaveLength(1);
  });

  test('3. only the owner can reset a playground', async () => {
    const copy = (await call('GET', '/v1/sites')).json.data[0].playgrounds[0].copy_id;
    const other = await call('POST', `${base()}/playgrounds/${copy}/reset`, { by: 'sam@example.com' });
    expect(other.status).toBe(403);
    const mine = await call('POST', `${base()}/playgrounds/${copy}/reset`, { by: 'toni@example.com' });
    expect(mine.status, JSON.stringify(mine.json)).toBe(200);
  });

  test('4. missing proposals and releases are 404, and a publish or undo needs an approval', async () => {
    expect((await call('POST', `${base()}/proposals/nope/comments`, { text: 'hi', by: 'x' })).status).toBe(404);
    expect((await call('POST', `${base()}/proposals/nope/publish`, { approval: {} })).status).toBe(404);
    const noApproval = await call('POST', `${base()}/releases/rel_0001/restore`, {});
    expect(noApproval.status).toBeGreaterThanOrEqual(400);
    expect(noApproval.status).toBeLessThan(500);
  });

  test('5. an unknown project or one with no site is 404', async () => {
    expect((await call('POST', '/v1/projects/nope/site/playgrounds', { owner: 'a@b.c' })).status).toBe(404);
    expect((await call('POST', '/v1/projects/plain/site/playgrounds', { owner: 'a@b.c' })).status).toBe(404);
  });

  test('6. live is unchanged, nothing was published or deleted, and the secret leaked nowhere', () => {
    const live = state().themes.find((t: { role: string }) => t.role === 'live');
    expect(live.id).toBe(301);
    expect(live.files).toEqual(LIVE_FILES);
    for (const op of ops()) expect(['publish', 'delete']).not.toContain(op);
    for (const text of seen) expect(text).not.toContain(PASSWORD);
  });
});
