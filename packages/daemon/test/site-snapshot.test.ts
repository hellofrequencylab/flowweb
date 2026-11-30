// FW-C-178: the daily live-site snapshot, and fwd taking it on its own timer.
import { createFakeSite, guardSite } from '@fw/adapters';
import type { Reader } from '@fw/eventlog';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { type Daemon, startDaemon } from '../src/daemon.ts';
import {
  connectedSnapshotSites,
  listSiteSnapshots,
  readSiteSnapshot,
  takeSiteSnapshot,
} from '../src/runtime/site-snapshot.ts';
import { tempDir } from './git-fixtures.ts';

let tmp: ReturnType<typeof tempDir>;
let d: Daemon | undefined;
beforeEach(() => {
  tmp = tempDir();
});
afterEach(async () => {
  await d?.stop();
  d = undefined;
  tmp.cleanup();
});

const site = () => guardSite(createFakeSite({ files: { 'a.txt': 'one', 'b.txt': 'two' } }));

describe('site snapshots', () => {
  test('a snapshot reads back the live files, and a bad day or site id is refused', async () => {
    const r = await takeSiteSnapshot(tmp.path, 'shop', site(), { now: new Date('2026-12-01T00:00:00Z') });
    expect(r.snapshot.bytes).toBe(6);
    const back = readSiteSnapshot(tmp.path, 'shop', '2026-12-01');
    expect([...back.files.keys()].sort()).toEqual(['a.txt', 'b.txt']);
    expect(() => readSiteSnapshot(tmp.path, 'shop', '../../x')).toThrow(/snapshot day/);
    expect(() => readSiteSnapshot(tmp.path, 'shop', '2026-12-02')).toThrow(/no snapshot/);
    expect(() => listSiteSnapshots(tmp.path, '..')).toThrow(/site id/);
  });

  test('connected sites are listed by project id, and a missing key fails only when that site is read', async () => {
    const c = { platform: 'nowhere', site: 'x.example', credential: 'crd_missing0001', owned_paths: [] };
    const reader = { get: () => ({ value: JSON.stringify({ prj_one: c }) }) } as unknown as Reader;
    const sites = connectedSnapshotSites(reader, tmp.path);
    expect(sites.map((s) => s.site_id)).toEqual(['prj_one']);
    await expect(sites[0]?.site.liveCopy()).rejects.toThrow();
  });

  test('fwd takes the snapshot of each connected site on its timer', async () => {
    const s = site();
    d = await startDaemon({
      fwHome: tmp.path,
      port: 0,
      log: () => {},
      snapshotSites: async () => [{ site_id: 'shop', site: s }],
      siteSnapshotCheckMs: 25,
    });
    const today = new Date().toISOString().slice(0, 10);
    await expect.poll(() => listSiteSnapshots(tmp.path, 'shop'), { timeout: 5_000 }).toContain(today);
    const row = d.writer.get<{ n: number }>(
      "SELECT count(*) AS n FROM events WHERE type = 'system.backup_completed'",
    );
    expect(row?.n).toBe(1);
  });
});
