// Probe for FW-C-259 (the daemon's limits from the Aikido audit, 2026-12-28):
// `pnpm probe security/aikido-daemon-limits`. Tier 0.
// Proves:
//   1. A printed pairing code stops working after PAIR_CODE_TTL_MS (Aikido 1579651674).
//   2. A chain that fails verification engages the kill switch, once, with its event (1579651763).
//   3. A command whose output passes maxOutput is stopped and rejected, so an agent-made diff cannot
//      grow the daemon's memory without bound (1579651780).
//   4. A site change request whose agent leaves thousands of files fails without reading them back,
//      and one that changes more than MAX_CHANGED_FILES fails without holding them all (1579651691).
import { existsSync, mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { createAdapter, createFakeSite, guardSite } from '../../packages/adapters/src/index.ts';
import { PAIR_CODE_TTL_MS, PairingStore } from '../../packages/daemon/src/auth.ts';
import { engageKillSwitchForChain } from '../../packages/daemon/src/daemon.ts';
import { ExecOutputTooLarge, execArgv } from '../../packages/daemon/src/runtime/exec.ts';
import {
  MAX_CHANGED_FILES,
  MAX_WALK_ENTRIES,
  requestSiteChange,
} from '../../packages/daemon/src/site/change-request.ts';
import { openStore } from '../../packages/eventlog/src/index.ts';
import { loadPolicy } from '../../packages/policy/src/index.ts';

const root = join(import.meta.dirname, '..', '..');
const tmp = (p: string) => realpathSync(mkdtempSync(join(tmpdir(), p)));

describe('the daemon refuses what it used to hold (FW-C-259)', () => {
  test('1. a pairing code is good for a limited time only', () => {
    const store = new PairingStore(tmp('fw-pair-'));
    const code = store.ensurePairingCode(true);
    expect(store.pendingCode()).toBe(code);
    const old = (Date.now() - PAIR_CODE_TTL_MS - 60_000) / 1000;
    utimesSync(store.codePath, old, old);
    expect(store.pendingCode()).toBeUndefined();
    expect(existsSync(store.codePath)).toBe(false);
  });

  test('2. a broken chain pulls the kill switch, once, and says so', () => {
    const home = tmp('fw-chain-');
    const s = openStore({ path: join(home, 'fw.db'), lockPath: join(home, 'fwd.lock') });
    try {
      const w = s.writer!;
      expect(engageKillSwitchForChain(w, 42, 'hash mismatch')).toBe(true);
      expect(engageKillSwitchForChain(w, 42, 'hash mismatch')).toBe(false);
      const row = w.get<{ value: string; updated_by: string }>(
        `SELECT value, updated_by FROM settings WHERE key = 'kill_switch'`,
      );
      expect(JSON.parse(row!.value).engaged).toBe(true);
      expect(row!.updated_by).toBe('system');
      const ev = w.all<{ n: number }>(
        `SELECT count(*) AS n FROM events WHERE type = 'system.kill_switch_engaged'`,
      );
      expect(ev[0]!.n).toBe(1);
    } finally {
      s.close();
    }
  });

  test('3. output past maxOutput stops the command', async () => {
    const big = execArgv(process.execPath, ['-e', "process.stdout.write('x'.repeat(5_000_000))"], {
      maxOutput: 100_000,
    });
    await expect(big).rejects.toBeInstanceOf(ExecOutputTooLarge);
    // Control: the same command under the limit still resolves.
    const small = await execArgv(process.execPath, ['-e', "process.stdout.write('x'.repeat(10))"], {
      maxOutput: 100_000,
    });
    expect(small.stdout).toBe('x'.repeat(10));
  });

  function changeRequest(writeExtra: (siteDir: string) => void) {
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
        workRoot: tmp('fw-site-limits-'),
        start: { scenario: 'site_change', killGraceMs: 300 },
        onEvent: () => {},
      },
      { text: 'Change the announcement', requester: 'helper@example.test', ownedPaths: [] },
    );
  }

  test('4a. thousands of files left behind fail the request before they are read', async () => {
    const r = await changeRequest((dir) => {
      mkdirSync(join(dir, 'flood'), { recursive: true });
      for (let i = 0; i <= MAX_WALK_ENTRIES; i++) writeFileSync(join(dir, 'flood', `f${i}.txt`), '');
    });
    expect(r.status).toBe('failed');
    expect(r.reply).toContain('more than FlowWeb will read back');
    expect(r.copy ?? null).toBeNull();
  });

  test('4b. a nest deeper than any site fails the request', async () => {
    const r = await changeRequest((dir) => {
      let p = dir;
      for (let i = 0; i < 40; i++) p = join(p, 'd');
      mkdirSync(p, { recursive: true });
      writeFileSync(join(p, 'x.txt'), 'x');
    });
    expect(r.status).toBe('failed');
    expect(r.reply).toContain('nested too deep');
  });

  test('4c. more than the file limit fails without a copy', async () => {
    const r = await changeRequest((dir) => {
      mkdirSync(join(dir, 'many'), { recursive: true });
      for (let i = 0; i < MAX_CHANGED_FILES + 5; i++) writeFileSync(join(dir, 'many', `f${i}.txt`), `v${i}`);
    });
    expect(r.status).toBe('failed');
    expect(r.reply).toContain(`more than the ${MAX_CHANGED_FILES} files allowed`);
    expect(r.copy ?? null).toBeNull();
  });
});
