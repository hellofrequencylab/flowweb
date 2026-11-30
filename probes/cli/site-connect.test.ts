// Probe for FW-C-176 (tie a project to its live site): `pnpm probe cli/site-connect`. Tier 0.
// Surfaces: the fw CLI (fw project add, fw site connect, fw site show, all --json), run on a fresh
// FW_HOME. No platform is called: connecting only records the connection.
// Proves:
//   1. A project starts with no site.
//   2. A connection naming a secret instead of a credential handle, or an owned path outside the
//      site, is refused and nothing is saved; the refused secret is not in the database.
//   3. fw site connect saves platform, site, credential handle, repository and the client-owned files;
//      fw site show returns them; connecting again with the same values changes nothing.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { dbPath, fw, fwJson } from '../c0/_lib.mjs';

const PASSWORD = 'shptka_probe1111111111111111111111';
const HANDLE = 'crd_probestore';

const home = mkdtempSync(join(tmpdir(), 'fw-site-connect-'));
const env = { FW_VENDOR: 'fake' };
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

describe('FW-C-176 fw site connect', () => {
  test('0. a project to connect', () => {
    expect(fwJson(['project', 'add', 'shop'], { home, env }).status).toBe(0);
  });

  test('1. a project starts with no site', () => {
    expect(fwJson(['site', 'show', 'shop'], { home, env }).json.connection).toBeNull();
  });

  test('2. a secret or an escaping path is refused and nothing is saved', () => {
    const secret = good.map((a) => (a === HANDLE ? PASSWORD : a));
    const r1 = fw(secret, { home, env });
    expect(r1.status).not.toBe(0);
    const r2 = fw(
      good.map((a) => (a.startsWith('templates/') ? '../outside.json' : a)),
      { home, env },
    );
    expect(r2.status).not.toBe(0);
    expect(fwJson(['site', 'show', 'shop'], { home, env }).json.connection).toBeNull();
  });

  test('3. connect saves the connection; show returns it; the same again changes nothing', () => {
    const r = fwJson(good, { home, env });
    expect(r.status).toBe(0);
    expect(r.json.connection).toMatchObject({
      platform: 'shopify',
      site: 'probe-store.myshopify.com',
      credential: HANDLE,
      repo_url: 'https://github.com/example/theme',
      owned_paths: ['config/settings_data.json', 'templates/*.json'],
    });
    const shown = fwJson(['site', 'show', 'shop'], { home, env }).json;
    expect(shown.connection).toEqual(r.json.connection);
    expect(fwJson(good, { home, env }).json.changed).toBe(false);
  });

  test('4. the refused secret never reached the database', () => {
    expect(readFileSync(dbPath(home)).includes(Buffer.from(PASSWORD))).toBe(false);
  });
});
