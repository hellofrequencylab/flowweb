// Probe for FW-C-199 (a member asks for a site change from flowweb.app, through fwd):
// `pnpm probe sites/site-ask-route`. Tier 0.
// probe-timeout-s: 180
// Surfaces: fwd's HTTP API (startDaemon from packages/daemon/src/daemon.ts, pairing off for the test),
// POST /v1/projects/{id}/site/ask, on a fresh FW_HOME set up with the fw CLI (project add, site
// connect), with the scripted fake vendor (FW_VENDOR=fake) as the agent and
// probes/adapters/_shopify-cli-stub.mjs standing in for the platform CLI (FW_SITE_CLI_BIN).
// Proves:
//   1. A helper's request changes that helper's own playground and answers a preview link and a
//      content hash; the live theme's files do not change.
//   2. A second request from the same person lands on the same playground: no new copy is made.
//   3. A viewer, a missing role and a missing asker are refused, and no copy is made or written.
//   4. Naming another person's playground, or the live copy, is refused with 403.
//   5. A project with no site answers 404.
//   6. Nothing is published or pushed to live, and the site's password is in no answer.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { fwJson } from '../c0/_lib.mjs';

const PASSWORD = 'shptka_probe3333333333333333333333';
const HANDLE = 'crd_askstore';
const b64 = (s: string) => Buffer.from(s).toString('base64');
const LIVE = {
  'layout/theme.liquid': b64('<html>'),
  'sections/announcement.liquid': b64('<p>Old</p>'),
  'templates/index.json': b64('{"order":["hero"]}'),
};

const home = realpathSync(mkdtempSync(join(tmpdir(), 'fw-ask-route-')));
const stubDir = realpathSync(mkdtempSync(join(tmpdir(), 'fw-ask-route-stub-')));
writeFileSync(join(stubDir, 'token'), PASSWORD);
writeFileSync(
  join(stubDir, 'state.json'),
  JSON.stringify({ themes: [{ id: 401, name: 'Live theme', role: 'live', files: LIVE }] }),
);
const bin = join(stubDir, 'shopify');
writeFileSync(
  bin,
  `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, '..', 'adapters', '_shopify-cli-stub.mjs')}" "${stubDir}" "$@"\n`,
);
chmodSync(bin, 0o755);
const env = { FW_SITE_CLI_BIN: bin, FW_VENDOR: 'fake' };
type Theme = { id: number; role: string; files: Record<string, string> };
const themes = () => JSON.parse(readFileSync(join(stubDir, 'state.json'), 'utf8')).themes as Theme[];
const live = () => themes().find((t) => t.role === 'live')!;
const calls = () =>
  existsSync(join(stubDir, 'calls.jsonl'))
    ? readFileSync(join(stubDir, 'calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l).argv as string[])
    : [];
const writes = () => calls().filter((a) => a[1] === 'push' || a[1] === 'duplicate').length;

let port = 0;
let stop: (() => Promise<void>) | undefined;
const seen: string[] = [];
function post(path: string, body: unknown): Promise<{ status: number; json: any }> {
  return new Promise((ok, fail) => {
    const data = JSON.stringify(body);
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path,
        headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json' },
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
    req.write(data);
    req.end();
  });
}
const ask = (body: Record<string, unknown>, project = 'shop') => post(`/v1/projects/${project}/site/ask`, body);
const helper = { by: 'mem_toni', name: 'Toni', role: 'helper' };

beforeAll(async () => {
  expect(fwJson(['project', 'add', 'shop'], { home, env }).status).toBe(0);
  expect(fwJson(['project', 'add', 'plain'], { home, env }).status).toBe(0);
  const connect = ['site', 'connect', 'shop', '--platform', 'shopify', '--site', 'ask-store.myshopify.com'];
  const c = fwJson([...connect, '--credential', HANDLE, '--owned', 'templates/*.json'], { home, env });
  expect(c.status, c.stderr).toBe(0);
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

describe('FW-C-199 ask for a site change through fwd', () => {
  let mine = '';

  test('1. a helper asks; the change lands on their own playground with a preview', async () => {
    const r = await ask({ ...helper, text: 'Change the announcement to say Free shipping this week' });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const d = r.json.data;
    expect(d.status).toBe('preview_ready');
    expect(d.changed).toEqual(['sections/announcement.liquid']);
    mine = String(d.copy.id);
    expect(mine).not.toBe('401');
    expect(d.copy.name).toMatch(/\[pg-[0-9a-f]{10}\.\d+\]$/);
    expect(d.copy.preview_url).toContain(mine);
    expect(d.content_hash).toMatch(/^[0-9a-f]{64}$/);
    const copy = themes().find((t) => String(t.id) === mine)!;
    expect(Buffer.from(copy.files['sections/announcement.liquid']!, 'base64').toString()).toContain('Free shipping');
    expect(live().id).toBe(401);
    expect(live().files).toEqual(LIVE);
  });

  test('2. the same person asking again reuses the same playground', async () => {
    const count = themes().length;
    const r = await ask({ ...helper, text: 'Make the announcement say Open late on Friday', copy_id: mine });
    expect(r.status).toBe(200);
    expect(String(r.json.data.copy.id)).toBe(mine);
    expect(themes().length).toBe(count);
  });

  test('3. a viewer, a missing role and a missing asker are refused before anything is written', async () => {
    const before = writes();
    const text = 'Change the announcement';
    expect((await ask({ by: 'mem_vic', role: 'viewer', text })).status).toBe(403);
    expect((await ask({ by: 'mem_vic', text })).status).toBe(403);
    expect((await ask({ by: 'mem_vic', role: 'agent', text })).status).toBe(403);
    expect((await ask({ role: 'helper', text })).status).toBeGreaterThanOrEqual(400);
    expect((await ask({ ...helper })).status).toBeGreaterThanOrEqual(400);
    expect(writes()).toBe(before);
  });

  test("4. another person's playground and the live copy are refused with 403", async () => {
    const other = { by: 'mem_byron', name: 'Byron', role: 'helper' };
    const theirs = await ask({ ...other, text: 'Change the announcement', copy_id: mine });
    expect(theirs.status).toBe(403);
    const onLive = await ask({ ...helper, text: 'Change the announcement', copy_id: '401' });
    expect(onLive.status).toBe(403);
    const copy = themes().find((t) => String(t.id) === mine)!;
    expect(Buffer.from(copy.files['sections/announcement.liquid']!, 'base64').toString()).toContain('Open late');
    expect(live().files).toEqual(LIVE);
  });

  test('5. a project with no site answers 404', async () => {
    expect((await ask({ ...helper, text: 'Change the announcement' }, 'plain')).status).toBe(404);
    expect((await ask({ ...helper, text: 'Change the announcement' }, 'nope')).status).toBe(404);
  });

  test('6. nothing was published or pushed to live, and the password is in no answer', () => {
    const all = calls();
    expect(all.some((a) => a[1] === 'publish')).toBe(false);
    expect(all.filter((a) => a[1] === 'push').some((a) => a.includes('401'))).toBe(false);
    expect(live().id).toBe(401);
    for (const text of seen) expect(text).not.toContain(PASSWORD);
  });
});
