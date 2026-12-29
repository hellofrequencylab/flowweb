// Probe for FW-C-265 (the daemon's limits, second pass after the Aikido retest of 2026-12-29):
// `pnpm probe security/aikido-daemon-bounds`. Tier 0.
// Proves:
//   1. A printed pairing code is good for ten minutes at most (Aikido 1579651674).
//   2. A site change request counts folders as well as files, adds up the sizes of what the agent
//      left before reading any of it, and leaves no folder behind when it ends (1579651691).
//   3. The diff the policy stage reads is bounded like the evidence diff: past the limit git is
//      stopped and the call rejects (1579651780).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { createAdapter, createFakeSite, guardSite } from '../../packages/adapters/src/index.ts';
import { PAIR_CODE_TTL_MS, PairingStore } from '../../packages/daemon/src/auth.ts';
import { branchPatch } from '../../packages/daemon/src/runtime/branch-diff.ts';
import { ExecOutputTooLarge } from '../../packages/daemon/src/runtime/exec.ts';
import { MAX_WALK_ENTRIES, requestSiteChange } from '../../packages/daemon/src/site/change-request.ts';
import { loadPolicy } from '../../packages/policy/src/index.ts';

const root = join(import.meta.dirname, '..', '..');
const tmp = (p: string) => realpathSync(mkdtempSync(join(tmpdir(), p)));

function changeRequest(workRoot: string, writeExtra: (siteDir: string) => void) {
  const site = guardSite(createFakeSite({ files: { 'sections/a.liquid': '<p>Old</p>' } }), { ownedPaths: [] });
  const fake = createAdapter('fake');
  const adapter = {
    ...fake,
    start: (...a: Parameters<typeof fake.start>) => {
      writeExtra(join(a[0].workspace.path, 'site'));
      return fake.start(...a);
    },
  };
  return requestSiteChange(
    {
      site,
      adapter,
      policy: loadPolicy(join(root, 'contracts-core', 'core-policy.yaml')),
      workRoot,
      start: { scenario: 'site_change', killGraceMs: 300 },
      onEvent: () => {},
    },
    { text: 'Change the announcement', requester: 'helper@example.test', ownedPaths: [] },
  );
}

describe('the daemon bounds what an agent leaves (FW-C-265)', () => {
  test('1. a pairing code expires within ten minutes', () => {
    expect(PAIR_CODE_TTL_MS).toBeLessThanOrEqual(10 * 60 * 1000);
    const store = new PairingStore(tmp('fw-pair-'));
    const code = store.ensurePairingCode(true);
    expect(store.pendingCode()).toBe(code);
    const old = (Date.now() - 601_000) / 1000;
    utimesSync(store.codePath, old, old);
    expect(store.pendingCode(), 'a code 601 s old still works').toBeUndefined();
  });

  test('2a. thousands of empty folders fail the request', async () => {
    const r = await changeRequest(tmp('fw-bounds-'), (dir) => {
      for (let i = 0; i <= MAX_WALK_ENTRIES; i++) mkdirSync(join(dir, 'flood', `d${i}`), { recursive: true });
    });
    expect(r.status).toBe('failed');
    expect(r.reply).toContain('more than FlowWeb will read back');
  });

  test('2b. files too large in total fail the request before they are read', async () => {
    const r = await changeRequest(tmp('fw-bounds-'), (dir) => {
      mkdirSync(join(dir, 'big'), { recursive: true });
      for (let i = 0; i < 5; i++) {
        const p = join(dir, 'big', `f${i}.bin`);
        writeFileSync(p, '');
        truncateSync(p, 20_000_000); // sparse: the size is real, the disk is not used
      }
    });
    expect(r.status).toBe('failed');
    expect(r.reply).toContain('too large in total');
  });

  test('2c. the request leaves no folder behind', async () => {
    const workRoot = tmp('fw-bounds-');
    const r = await changeRequest(workRoot, () => {});
    expect(r.status).not.toBe('failed');
    expect(readdirSync(workRoot), 'the agent folder outlived the request').toEqual([]);
  });

  test('3. the policy-stage diff is bounded', async () => {
    const repo = tmp('fw-patch-');
    const g = (...a: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...a], { cwd: repo }).toString().trim();
    g('init', '-q');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    g('add', '.');
    g('commit', '-qm', 'base');
    const base = g('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'a.txt'), `${'x'.repeat(200)}\n`.repeat(500));
    g('commit', '-qam', 'big');
    const head = g('rev-parse', 'HEAD');
    await expect(branchPatch(repo, base, head, 1_000)).rejects.toBeInstanceOf(ExecOutputTooLarge);
    expect((await branchPatch(repo, base, head, 10_000_000)).length).toBeGreaterThan(1_000);
  });
});
