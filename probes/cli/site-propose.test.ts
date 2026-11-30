// Probe for FW-C-187 (fw site propose and fw site proposals for a connected project):
// `pnpm probe cli/site-propose`. Tier 0.
// Surfaces: the fw CLI (fw project add, fw site connect, fw site propose, fw site proposals, all
// --json) on a fresh FW_HOME, with probes/adapters/_shopify-cli-stub.mjs standing in for the platform
// CLI (FW_SITE_CLI_BIN) and a local bare repository as the site's repository; siteRepoMirror from
// packages/daemon/src/index.ts.
// Proves:
//   1. A connected site starts with no proposals.
//   2. fw site propose makes a preview copy holding live plus the playground's change, opens a pull
//      request with exactly that change, and prints the approval ask bound to the preview's content.
//      The live theme is not written, nothing is published or deleted, client-owned files are left
//      out, and the secret is in no output.
//   3. fw site proposals lists it, and the site's propose log records it.
//   4. A viewer is refused with nothing left behind, and the refusal is in the propose log.
//   5. The mirror FlowWeb keeps of a site's repository is cloned once and brought up to date after.
//      It sits outside the folders a backup carries, and an address holding a token is refused.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { siteRepoMirror } from '../../packages/daemon/src/index.ts';
import { fwJson } from '../c0/_lib.mjs';

const PASSWORD = 'shptka_probe2222222222222222222222';
const HANDLE = 'crd_probestore';
const b64 = (s: string) => Buffer.from(s).toString('base64');
const tmp = (tag: string) => realpathSync(mkdtempSync(join(tmpdir(), `fw-site-propose-${tag}-`)));

const home = tmp('home');
const stubDir = tmp('stub');
const live = { 'layout/theme.liquid': b64('<html>'), 'templates/index.json': b64('{"order":["hero"]}') };
writeFileSync(join(stubDir, 'token'), PASSWORD);
writeFileSync(
  join(stubDir, 'state.json'),
  JSON.stringify({
    themes: [
      { id: 201, name: 'Live theme', role: 'live', files: live },
      {
        id: 202,
        name: 'Toni playground',
        role: 'unpublished',
        files: { ...live, 'sections/banner.liquid': b64('hi'), 'templates/index.json': b64('{"order":[]}') },
      },
    ],
  }),
);
const bin = join(stubDir, 'shopify');
writeFileSync(
  bin,
  `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, '..', 'adapters', '_shopify-cli-stub.mjs')}" "${stubDir}" "$@"\n`,
);
chmodSync(bin, 0o755);
mkdirSync(join(home, 'creds'), { recursive: true, mode: 0o700 });
writeFileSync(join(home, 'creds', HANDLE), PASSWORD, { mode: 0o600 });

const bare = join(tmp('repo'), 'site.git');
const checkout = tmp('checkout');
const g = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...a], {
    cwd,
    encoding: 'utf8',
  });
execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', bare]);
execFileSync('git', ['init', '--quiet', '-b', 'main', checkout]);
g(checkout, 'commit', '--quiet', '--allow-empty', '-m', 'live site');
g(checkout, 'remote', 'add', 'origin', bare);
g(checkout, 'push', '--quiet', 'origin', 'main');

const env = { FW_SITE_CLI_BIN: bin, FW_VENDOR: 'fake' };
const themes = () =>
  JSON.parse(readFileSync(join(stubDir, 'state.json'), 'utf8')).themes as {
    id: number;
    role: string;
    files: Record<string, string>;
  }[];
const calls = () =>
  readFileSync(join(stubDir, 'calls.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l).argv as string[]);
const branches = () => g(bare, 'branch', '--list', 'propose/*').trim().split('\n').filter(Boolean);
const log = (id: string) =>
  readFileSync(join(home, 'sites', id, 'propose-log.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { type: string; code?: string });
const propose = (...extra: string[]) =>
  fwJson(
    ['site', 'propose', 'shop', '--copy', '202', '--title', 'New banner', '--repo-dir', checkout, ...extra],
    { home, env },
  );
let projectId = '';

describe('FW-C-187 fw site propose', () => {
  test('1. a connected site starts with no proposals', () => {
    expect(fwJson(['project', 'add', 'shop'], { home, env }).status).toBe(0);
    const c = fwJson(
      ['site', 'connect', 'shop', '--platform', 'shopify', '--site', 'probe-store.myshopify.com', '--credential', HANDLE, '--owned', 'templates/*.json'],
      { home, env },
    );
    expect(c.status, c.stderr).toBe(0);
    projectId = c.json.project_id;
    const r = fwJson(['site', 'proposals', 'shop'], { home, env });
    expect(r.status, r.stderr).toBe(0);
    expect(r.json).toEqual([]);
  });

  test('2. propose makes a preview and a pull request for the same content, and publishes nothing', () => {
    const r = propose('--by', 'Toni@Example.com', '--name', 'Toni', '--role', 'helper');
    expect(r.status, r.stderr).toBe(0);
    const p = r.json;
    expect(p.files).toEqual([{ path: 'sections/banner.liquid', change: 'added' }]);
    expect(p.skipped_owned).toEqual(['templates/index.json']);
    expect(p.proposer).toEqual({ id: 'toni@example.com', name: 'Toni', role: 'helper' });
    expect(p.approval).toMatchObject({
      status: 'pending',
      single_use: true,
      bind: { site_id: projectId, copy_id: p.preview.copy_id, content_hash: p.preview.content_hash },
    });

    const all = themes();
    expect(all.find((t) => t.id === 201)).toMatchObject({ role: 'live', files: live });
    const preview = all.find((t) => String(t.id) === p.preview.copy_id);
    expect(preview?.role).toBe('unpublished');
    expect(preview?.files).toEqual({ ...live, 'sections/banner.liquid': b64('hi') });
    for (const argv of calls()) {
      expect(['list', 'pull', 'duplicate', 'push']).toContain(argv[1]);
      expect(argv).not.toContain('--allow-live');
      if (argv[1] === 'push') expect(argv).toContain(p.preview.copy_id);
    }

    expect(branches().map((b) => b.trim())).toEqual([p.pr.branch]);
    expect(g(bare, 'diff', '--name-only', 'main', p.pr.branch).trim()).toBe('sections/banner.liquid');
    expect(g(bare, 'rev-parse', p.pr.branch).trim()).toBe(p.pr.head_sha);
    expect(r.stdout + r.stderr).not.toContain(PASSWORD);
  });

  test('3. the proposal is listed and logged', () => {
    const r = fwJson(['site', 'proposals', 'shop'], { home, env });
    expect(r.json).toHaveLength(1);
    expect(r.json[0].title).toBe('New banner');
    expect(log(projectId).map((e) => e.type)).toEqual(['site.proposed']);
  });

  test('4. a viewer is refused, nothing is left behind, and the refusal is logged', () => {
    const before = { themes: themes().length, branches: branches().length };
    const r = fwJson(['site', 'propose', 'shop', '--copy', '202', '--title', 'x', '--by', 'v@example.com', '--role', 'viewer', '--repo-dir', checkout], { home, env });
    expect(r.status).not.toBe(0);
    expect(JSON.stringify(r.json)).toMatch(/PROPOSE_ROLE/);
    expect({ themes: themes().length, branches: branches().length }).toEqual(before);
    expect(fwJson(['site', 'proposals', 'shop'], { home, env }).json).toHaveLength(1);
    expect(log(projectId).at(-1)).toMatchObject({ type: 'site.propose_refused', code: 'PROPOSE_ROLE' });
  });

  test("5. the mirror of a site's repository is cloned once, then kept up to date", async () => {
    const dir = await siteRepoMirror(home, 'prj_mirror', bare);
    expect(dir).toBe(join(home, 'cache', 'site-repos', 'prj_mirror.git'));
    const head = () => g(dir, 'rev-parse', 'main').trim();
    expect(head()).toBe(g(bare, 'rev-parse', 'main').trim());
    g(checkout, 'commit', '--quiet', '--allow-empty', '-m', 'a later release');
    g(checkout, 'push', '--quiet', 'origin', 'main');
    expect(await siteRepoMirror(home, 'prj_mirror', bare)).toBe(dir);
    expect(head()).toBe(g(checkout, 'rev-parse', 'main').trim());
    await expect(siteRepoMirror(home, 'prj_t', 'https://user:token@example.invalid/r.git')).rejects.toThrow(/token/);
  });
});
