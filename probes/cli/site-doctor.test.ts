// Probe for FW-C-185 (check a project's site connection end to end, reading only):
// `pnpm probe cli/site-doctor`. Tier 0.
// Surfaces: the fw CLI (fw project add, fw site connect, fw site doctor, all --json),
// run on a fresh FW_HOME, with probes/adapters/_shopify-cli-stub.mjs standing in for the platform CLI
// (FW_SITE_CLI_BIN) and holding a fake store, so no real store is touched.
// Proves:
//   1. Before connecting, fw site doctor fails and names the next step.
//   2. (setup) The site is connected with a credential handle; connecting calls no platform.
//   4. With the handle not set, doctor fails on the credential without touching the platform.
//   5. With the handle set, doctor passes every check (credential, reach, one live copy, owned files
//      found on live), the platform CLI only listed and read (no push, duplicate, publish or delete),
//      and the secret is in no output and not in the database.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { dbPath, fw, fwJson } from '../c0/_lib.mjs';

const PASSWORD = 'shptka_probe1111111111111111111111';
const HANDLE = 'crd_probestore';
const b64 = (s: string) => Buffer.from(s).toString('base64');

const home = mkdtempSync(join(tmpdir(), 'fw-site-doctor-'));
const stubDir = mkdtempSync(join(tmpdir(), 'fw-site-stub-'));
writeFileSync(join(stubDir, 'token'), PASSWORD);
writeFileSync(
  join(stubDir, 'state.json'),
  JSON.stringify({
    themes: [
      {
        id: 201,
        name: 'Live theme',
        role: 'live',
        files: {
          'layout/theme.liquid': b64('<html>'),
          'templates/index.json': b64('{}'),
          'config/settings_data.json': b64('{}'),
        },
      },
      { id: 202, name: 'Draft', role: 'unpublished', files: {} },
    ],
  }),
);
const bin = join(stubDir, 'shopify');
writeFileSync(
  bin,
  `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, '..', 'adapters', '_shopify-cli-stub.mjs')}" "${stubDir}" "$@"\n`,
);
chmodSync(bin, 0o755);
const env = { FW_SITE_CLI_BIN: bin, FW_VENDOR: 'fake' };
const calls = () =>
  existsSync(join(stubDir, 'calls.jsonl'))
    ? readFileSync(join(stubDir, 'calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l).argv as string[])
    : [];
const status = (j: { checks: { name: string; status: string }[] }) =>
  Object.fromEntries(j.checks.map((c) => [c.name, c.status]));
const good = [
  'site',
  'connect',
  'shop',
  '--platform',
  'shopify',
  '--site',
  'probe-store.myshopify.com',
  '--credential',
  HANDLE,
  '--repo-url',
  'https://github.com/example/theme',
  '--owned',
  'templates/*.json,config/settings_data.json',
];

describe('FW-C-185 fw site doctor', () => {
  test('0. a project to connect', () => {
    expect(fwJson(['project', 'add', 'shop'], { home, env }).status).toBe(0);
  });

  test('1. doctor fails before a site is connected', () => {
    const r = fwJson(['site', 'doctor', 'shop'], { home, env });
    expect(r.status).toBe(1);
    expect(r.json.ok).toBe(false);
    expect(JSON.stringify(r.json)).toMatch(/fw site connect shop/);
  });

  test('2. connect the site; nothing calls the platform', () => {
    expect(fwJson(good, { home, env }).status).toBe(0);
    expect(calls()).toEqual([]);
  });

  test('4. with the handle not set, doctor fails on the credential and never calls the platform', () => {
    const r = fwJson(['site', 'doctor', 'shop'], { home, env });
    expect(r.status).toBe(1);
    expect(status(r.json).credential).toBe('fail');
    expect(calls()).toEqual([]);
  });

  test('5. with the handle set, every check passes, only reads happen, and the secret leaks nowhere', () => {
    mkdirSync(join(home, 'creds'), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, 'creds', HANDLE), PASSWORD, { mode: 0o600 });
    const r = fwJson(['site', 'doctor', 'shop'], { home, env });
    expect(r.status, r.stderr).toBe(0);
    expect(r.json.ok).toBe(true);
    expect(status(r.json)).toMatchObject({
      connection: 'pass',
      repository: 'pass',
      credential: 'pass',
      reach: 'pass',
      live: 'pass',
      owned: 'pass',
    });
    const ops = calls().map((a) => a[1]);
    expect(ops.length).toBeGreaterThan(0);
    for (const op of ops) expect(['list', 'pull']).toContain(op);
    const text = fw(['site', 'doctor', 'shop'], { home, env });
    for (const out of [r.stdout, r.stderr, text.stdout, text.stderr]) expect(out).not.toContain(PASSWORD);
    const db = spawnSync('sqlite3', [dbPath(home), 'SELECT value FROM settings'], { encoding: 'utf8' });
    if (db.status === 0) expect(db.stdout).not.toContain(PASSWORD);
    expect(readFileSync(dbPath(home)).includes(Buffer.from(PASSWORD))).toBe(false);
  });
});
