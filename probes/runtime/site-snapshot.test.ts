// Probe for FW-C-178 (a daily snapshot of the live site, carried in FlowWeb's backups):
// `pnpm probe runtime/site-snapshot`. Tier 0.
// Surfaces: takeSiteSnapshot, listSiteSnapshots, readSiteSnapshot and runDailySiteSnapshots, exported
// by packages/daemon/src/index.ts; createCoreClient().backup / restore / doctor; and the fake site
// from packages/adapters/src/index.ts.
// Proves:
//   1. A snapshot holds every file of the live copy and its content hash, and taking it only reads
//      the live site: no write, copy or publish reaches the platform.
//   2. One snapshot per day: a second run on the same day changes nothing on disk.
//   3. A later day gets its own snapshot; the earlier day still reads back as it was, and a file that
//      did not change is stored once.
//   4. A snapshot whose stored file was altered is refused when read, not returned.
//   5. A site id that could escape the home is refused.
//   6. The daily run records one event per site, and a site that fails is reported and does not stop
//      the others.
//   7. `fw backup` carries the snapshots and `fw restore` puts them back readable; a site snapshot
//      alone does not make `fw doctor` say the home was backed up.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createFakeSite, guardSite, siteContentHash } from '../../packages/adapters/src/index.ts';
import {
  createCoreClient,
  listSiteSnapshots,
  readSiteSnapshot,
  runDailySiteSnapshots,
  takeSiteSnapshot,
} from '../../packages/daemon/src/index.ts';
import { openStore } from '../../packages/eventlog/src/index.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b?: Uint8Array) => (b ? new TextDecoder().decode(b) : undefined);
const DAY1 = new Date('2026-12-01T09:00:00Z');
const DAY2 = new Date('2026-12-02T09:00:00Z');

let tmp: string;
let home: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'fw-probe-snap-')));
  home = join(tmp, 'home');
  mkdirSync(join(home, 'db'), { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function shop() {
  const raw = createFakeSite({ files: { 'layout/theme.liquid': '<html>v1', 'assets/app.css': 'body{}' } });
  return { raw, site: guardSite(raw) };
}

/** What the client does in their own admin: a new version of one file goes live. */
async function editLive(raw: ReturnType<typeof createFakeSite>, path: string, body: string) {
  const live = (await raw.listCopies()).find((c) => c.role === 'live')!;
  const next = await raw.createCopy('edited', live.id);
  await raw.writeFiles(next.id, new Map([[path, enc(body)]]));
  await raw.publish(next.id);
  raw.calls.length = 0;
}

const blobs = (siteId: string) => readdirSync(join(home, 'sites', siteId, 'blobs'));

describe('daily live-site snapshot (FW-C-178)', () => {
  test('1. a snapshot holds the live files and only reads the site', async () => {
    const { raw, site } = shop();
    const live = await site.liveCopy();
    const r = await takeSiteSnapshot(home, 'shop', site, { now: DAY1 });
    expect(r.taken).toBe(true);
    expect(r.snapshot).toMatchObject({ site_id: 'shop', day: '2026-12-01', copy_id: live.id });
    expect(r.snapshot.content_hash).toBe(await site.contentHash(live.id));
    expect(Object.keys(r.snapshot.files).sort()).toEqual(['assets/app.css', 'layout/theme.liquid']);
    const back = readSiteSnapshot(home, 'shop', '2026-12-01');
    expect(dec(back.files.get('layout/theme.liquid'))).toBe('<html>v1');
    expect(siteContentHash(back.files)).toBe(r.snapshot.content_hash);
    expect(raw.calls.filter((c) => c.op !== 'read')).toEqual([]);
    expect(raw.calls.every((c) => c.copy_id === live.id)).toBe(true);
  });

  test('2. one snapshot per day: a second run changes nothing', async () => {
    const { raw, site } = shop();
    await takeSiteSnapshot(home, 'shop', site, { now: DAY1 });
    const file = join(home, 'sites', 'shop', 'snapshots', '2026-12-01.json');
    const before = readFileSync(file, 'utf8');
    await editLive(raw, 'layout/theme.liquid', '<html>v2');
    const again = await takeSiteSnapshot(home, 'shop', site, { now: new Date('2026-12-01T23:00:00Z') });
    expect(again.taken).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(listSiteSnapshots(home, 'shop')).toEqual(['2026-12-01']);
  });

  test('3. a later day is added, the earlier day is kept, unchanged files are stored once', async () => {
    const { raw, site } = shop();
    await takeSiteSnapshot(home, 'shop', site, { now: DAY1 });
    expect(blobs('shop')).toHaveLength(2);
    await editLive(raw, 'layout/theme.liquid', '<html>v2');
    const second = await takeSiteSnapshot(home, 'shop', site, { now: DAY2 });
    expect(second.taken).toBe(true);
    expect(listSiteSnapshots(home, 'shop')).toEqual(['2026-12-01', '2026-12-02']);
    expect(dec(readSiteSnapshot(home, 'shop', '2026-12-01').files.get('layout/theme.liquid'))).toBe('<html>v1');
    expect(dec(readSiteSnapshot(home, 'shop', '2026-12-02').files.get('layout/theme.liquid'))).toBe('<html>v2');
    expect(blobs('shop')).toHaveLength(3);
  });

  test('4. an altered stored file is refused when read', async () => {
    const { site } = shop();
    const r = await takeSiteSnapshot(home, 'shop', site, { now: DAY1 });
    const sha = r.snapshot.files['layout/theme.liquid']!.sha256;
    const blob = join(home, 'sites', 'shop', 'blobs', sha);
    writeFileSync(blob, '<html>tampered');
    expect(() => readSiteSnapshot(home, 'shop', '2026-12-01')).toThrowError(/does not match/);
  });

  test('5. an unsafe site id is refused', async () => {
    const { site } = shop();
    for (const bad of ['../x', 'a/b', '', '.', 'a b'])
      await expect(takeSiteSnapshot(home, bad, site, { now: DAY1 })).rejects.toThrow(/site id/);
    expect(existsSync(join(home, 'sites'))).toBe(false);
    expect(existsSync(join(tmp, 'x'))).toBe(false);
  });

  test('6. the daily run records each site, and one failing site does not stop the others', async () => {
    const good = shop().site;
    const down = { ...shop().site, liveCopy: async () => Promise.reject(new Error('platform is down')) };
    const s = openStore({ path: join(home, 'db', 'fw.sqlite'), lockPath: join(home, 'fwd.lock') });
    try {
      const sites = [
        { site_id: 'down', site: down },
        { site_id: 'shop', site: good },
      ];
      const out = await runDailySiteSnapshots(home, s.writer!, sites, { now: DAY1 });
      expect(out.find((o) => o.site_id === 'shop')).toMatchObject({ taken: true, day: '2026-12-01' });
      expect(out.find((o) => o.site_id === 'down')?.error).toMatch(/platform is down/);
      expect(listSiteSnapshots(home, 'shop')).toEqual(['2026-12-01']);
      const rows = s
        .reader()
        .all<{ type: string; payload: string }>('SELECT type, payload FROM events ORDER BY seq');
      const ev = rows.map((r) => ({ type: r.type, ...(JSON.parse(r.payload) as Record<string, unknown>) }));
      expect(ev.find((e) => e.type === 'system.backup_completed')).toMatchObject({
        kind: 'site_snapshot',
        site_id: 'shop',
        day: '2026-12-01',
      });
      expect(ev.find((e) => e.type === 'system.health_degraded')).toMatchObject({ site_id: 'down' });
      // The same day again: nothing new is taken and no second completed event is written.
      const rerun = await runDailySiteSnapshots(home, s.writer!, [sites[1]!], { now: DAY1 });
      expect(rerun[0]).toMatchObject({ taken: false });
      const n = s.reader().get<{ n: number }>("SELECT count(*) AS n FROM events WHERE type = 'system.backup_completed'");
      expect(n?.n).toBe(1);
    } finally {
      s.close();
    }
  });

  test('7. fw backup carries the snapshots, fw restore puts them back, doctor is not fooled', async () => {
    const { site } = shop();
    mkdirSync(join(home, 'creds'), { recursive: true });
    writeFileSync(join(home, 'creds', 'crd_fake0001'), 'never-in-a-backup');
    const s = openStore({ path: join(home, 'db', 'fw.sqlite'), lockPath: join(home, 'fwd.lock') });
    const [taken] = await runDailySiteSnapshots(home, s.writer!, [{ site_id: 'shop', site }], { now: DAY1 });
    s.close();
    const client = createCoreClient({ home, repoDir: tmp });
    const out = join(tmp, 'b', 'fw-backup.tar');
    try {
      const before = await client.doctor();
      expect(before.checks.find((c) => c.name === 'last_backup')?.status).toBe('warn');
      await client.backup(out);
      expect(statSync(out).size).toBeGreaterThan(0);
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
    expect(listSiteSnapshots(fresh, 'shop')).toEqual(['2026-12-01']);
    const back = readSiteSnapshot(fresh, 'shop', '2026-12-01');
    expect(back.snapshot.content_hash).toBe(taken?.content_hash);
    expect(dec(back.files.get('assets/app.css'))).toBe('body{}');
    expect(existsSync(join(fresh, 'creds'))).toBe(false);
  });
});
