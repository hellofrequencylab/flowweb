// Probe for FW-C-199 (the live-edit catch runs once a day for every connected site, from the daily
// snapshot): `pnpm probe runtime/site-live-edits-daily`. Tier 0.
// Surfaces: runDailyLiveEditCatch, takeSiteSnapshot, startDaemon and LocalBareHost, exported by
// packages/daemon/src/index.ts; openStore from packages/eventlog/src/index.ts; the fake site from
// packages/adapters/src/index.ts. The site repository is a local bare repository, so nothing here
// reaches a network.
// Proves:
//   1. Before today's snapshot exists nothing is checked: no pull request, no record, no mirror.
//   2. After the snapshot, a live edit is raised as one pull request holding the live version, from
//      a mirror kept under $FW_HOME/cache/site-repos/<id>.git, outside what backups carry. The day's finding is recorded on disk, one
//      reconciler.drift_detected event is written, and the platform is not read again.
//   3. A second pass the same day does nothing more.
//   4. A site with no repository is reported and skipped; a site whose repository cannot be reached
//      or whose address carries a user name or token is one system.health_degraded event and no
//      record, the other sites still run, and the next pass tries a failed site again.
//   5. The next day the mirror is brought up to date first: once the pull request has merged, a day
//      with no new live edit raises nothing; a further live edit raises a new pull request.
//   6. fwd runs the catch on its own after the snapshot, with no command from anyone.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createFakeSite, guardSite } from '../../packages/adapters/src/index.ts';
import * as daemon from '../../packages/daemon/src/index.ts';
import { openStore } from '../../packages/eventlog/src/index.ts';

type Result = { site_id: string; day: string; outcome: string; pr_url?: string; error?: string };
type Conn = { platform: string; site: string; credential: string; repo_url: string | null; owned_paths: string[]; connected_at: string };
type Opts = { connections?: Record<string, Conn>; now?: Date; env?: NodeJS.ProcessEnv };
const { LocalBareHost, takeSiteSnapshot, startDaemon } = daemon;
const runDaily = (daemon as unknown as { runDailyLiveEditCatch?: (h: string, w: unknown, o?: Opts) => Promise<Result[]> })
  .runDailyLiveEditCatch;

const enc = (s: string) => new TextEncoder().encode(s);
const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=probe', '-c', 'user.email=probe@localhost', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const DAY1 = new Date('2026-12-01T09:00:00Z');
const DAY2 = new Date('2026-12-02T09:00:00Z');
const DAY3 = new Date('2026-12-03T09:00:00Z');
const SITE = { 'layout/theme.liquid': '<html>v1</html>', 'templates/index.json': '{"order":["hero"]}' };
const conn = (repo_url: string | null): Conn => ({
  platform: 'fake',
  site: 'corner.example',
  credential: 'crd_probe0001',
  repo_url,
  owned_paths: ['templates/*.json'],
  connected_at: '2026-12-01T00:00:00Z',
});

let tmp: string;
let home: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'fw-probe-live-daily-')));
  home = join(tmp, 'home');
  mkdirSync(join(home, 'db'), { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** The site's repository on a local host, holding the record of SITE on main. */
async function siteRepo(name = 'theme') {
  const host = await LocalBareHost.init(join(tmp, `${name}.git`));
  const work = join(tmp, `${name}-work`);
  mkdirSync(work);
  g(work, 'init', '--quiet', '-b', 'main');
  for (const [p, body] of Object.entries({ ...SITE, 'README.md': 'how we work\n' })) {
    mkdirSync(dirname(join(work, p)), { recursive: true });
    writeFileSync(join(work, p), body);
  }
  g(work, 'add', '-A');
  g(work, 'commit', '--quiet', '-m', 'the record');
  await host.pushBranch({ cwd: work, branch: 'main' });
  return host;
}

function shop() {
  const raw = createFakeSite({ files: SITE });
  const site = guardSite(raw, { ownedPaths: ['templates/*.json'] });
  /** What the client does in the platform's own editor: it changes the live copy directly. */
  const clientEdits = async (files: Record<string, string>) => {
    const live = (await raw.listCopies()).find((c) => c.role === 'live')!;
    await raw.writeFiles(live.id, new Map(Object.entries(files).map(([p, v]) => [p, enc(v)])));
  };
  return { raw, site, clientEdits };
}

const store = () => openStore({ path: join(home, 'db', 'fw.sqlite'), lockPath: join(home, 'fwd.lock') });
const count = (w: { get<T>(sql: string): T | undefined }, type: string) =>
  w.get<{ n: number }>(`SELECT count(*) AS n FROM events WHERE type = '${type}'`)?.n ?? 0;

describe('the daily live-edit catch (FW-C-199)', () => {
  test('the surface exists', () => {
    expect(typeof runDaily, 'MISSING: runDailyLiveEditCatch is not exported by the daemon').toBe('function');
  });

  test('1-3, 5. a live edit is raised once from the day\'s snapshot, and the next day starts from the merged record', async () => {
    const host = await siteRepo();
    const { raw, site, clientEdits } = shop();
    const s = store();
    const w = s.writer!;
    const connections = { shop: conn(host.barePath) };
    try {
      await clientEdits({ 'templates/index.json': '{"order":["hero","sale"]}' });

      // 1. no snapshot yet
      expect(await runDaily!(home, w, { connections, now: DAY1 })).toEqual([]);
      expect(await host.listPullRequests()).toEqual([]);
      expect(existsSync(join(home, 'sites', 'shop'))).toBe(false);
      expect(existsSync(join(home, 'cache'))).toBe(false);

      // 2. after the snapshot
      await takeSiteSnapshot(home, 'shop', site, { now: DAY1 });
      raw.calls.length = 0;
      const first = await runDaily!(home, w, { connections, now: DAY1 });
      expect(first).toMatchObject([{ site_id: 'shop', day: '2026-12-01', outcome: 'raised' }]);
      const prs = await host.listPullRequests();
      expect(prs).toHaveLength(1);
      expect(prs[0]).toMatchObject({ state: 'open', base: 'main', url: first[0]!.pr_url });
      expect(g(host.barePath, 'show', `${prs[0]!.head}:templates/index.json`)).toBe('{"order":["hero","sale"]}');
      expect(g(host.barePath, 'show', `${prs[0]!.head}:README.md`)).toBe('how we work');
      expect(existsSync(join(home, 'cache', 'site-repos', 'shop.git', 'HEAD'))).toBe(true);
      const record = JSON.parse(readFileSync(join(home, 'sites', 'shop', 'live-edits', '2026-12-01.json'), 'utf8'));
      expect(record).toMatchObject({ outcome: 'raised', pr_url: first[0]!.pr_url, edits: { changed: ['templates/index.json'] } });
      expect(count(w, 'reconciler.drift_detected')).toBe(1);
      expect(raw.calls).toEqual([]);

      // 3. the same day again
      expect(await runDaily!(home, w, { connections, now: DAY1 })).toEqual([]);
      expect(await host.listPullRequests()).toHaveLength(1);
      expect(count(w, 'reconciler.drift_detected')).toBe(1);

      // 5. merged overnight; the next day has nothing new, the day after has a new edit
      await host.merge(prs[0]!.number);
      await takeSiteSnapshot(home, 'shop', site, { now: DAY2 });
      expect(await runDaily!(home, w, { connections, now: DAY2 })).toMatchObject([{ day: '2026-12-02', outcome: 'none' }]);
      expect(await host.listPullRequests()).toHaveLength(1);
      await clientEdits({ 'layout/theme.liquid': '<html>v2</html>' });
      await takeSiteSnapshot(home, 'shop', site, { now: DAY3 });
      expect(await runDaily!(home, w, { connections, now: DAY3 })).toMatchObject([{ outcome: 'raised' }]);
      const later = await host.listPullRequests();
      expect(later).toHaveLength(2);
      expect(g(host.barePath, 'show', `${later[0]!.head}:layout/theme.liquid`)).toBe('<html>v2</html>');
      expect(g(host.barePath, 'show', `${later[0]!.head}:templates/index.json`)).toBe('{"order":["hero","sale"]}');
      expect(count(w, 'reconciler.drift_detected')).toBe(2);
    } finally {
      s.close();
    }
  });

  test('4. a site with no repository or an unreachable one does not stop the others, and is tried again', async () => {
    const host = await siteRepo();
    const s = store();
    const w = s.writer!;
    const missing = join(tmp, 'not-there.git');
    const connections = {
      norepo: conn(null),
      broken: conn(missing),
      token: conn(`https://${['someone', 'made-up'].join(':')}@git.example/shop.git`),
      shop: conn(host.barePath),
    };
    try {
      for (const id of Object.keys(connections)) {
        const { site, clientEdits } = shop();
        await clientEdits({ 'layout/theme.liquid': `<html>${id}</html>` });
        await takeSiteSnapshot(home, id, site, { now: DAY1 });
      }
      const rs = await runDaily!(home, w, { connections, now: DAY1 });
      expect(rs.map((r) => [r.site_id, r.outcome])).toEqual([
        ['norepo', 'no_repo'],
        ['broken', 'failed'],
        ['token', 'failed'],
        ['shop', 'raised'],
      ]);
      expect(rs[2]!.error).toMatch(/user name or token/);
      expect(rs[2]!.error).not.toContain('made-up');
      expect(existsSync(join(home, 'cache', 'site-repos', 'token.git'))).toBe(false);
      expect(count(w, 'system.health_degraded')).toBe(2);
      expect(existsSync(join(home, 'sites', 'broken', 'live-edits', '2026-12-01.json'))).toBe(false);
      expect(await host.listPullRequests()).toHaveLength(1);

      // the repository comes back: the next pass picks the failed site up
      const fixed = await siteRepo('late');
      const again = await runDaily!(home, w, { connections: { ...connections, broken: conn(fixed.barePath) }, now: DAY1 });
      expect(again.map((r) => [r.site_id, r.outcome])).toEqual([
        ['norepo', 'no_repo'],
        ['broken', 'raised'],
        ['token', 'failed'],
      ]);
      expect(await fixed.listPullRequests()).toHaveLength(1);
    } finally {
      s.close();
    }
  });

  test('6. fwd runs the catch itself after the snapshot', async () => {
    expect(typeof runDaily).toBe('function');
    const host = await siteRepo();
    const { site, clientEdits } = shop();
    await clientEdits({ 'layout/theme.liquid': '<html>v2</html>' });
    const d = await startDaemon({
      fwHome: home,
      port: 0,
      log: () => {},
      snapshotSites: async () => [{ site_id: 'shop', site }],
      siteSnapshotCheckMs: 50,
      liveEditCatchDelayMs: 50,
      liveEditCatch: { connections: { shop: conn(host.barePath) } },
    } as Parameters<typeof startDaemon>[0]);
    try {
      await expect.poll(async () => (await host.listPullRequests()).length, { timeout: 20_000, interval: 100 }).toBe(1);
      const pr = (await host.listPullRequests())[0]!;
      expect(g(host.barePath, 'show', `${pr.head}:layout/theme.liquid`)).toBe('<html>v2</html>');
      await expect.poll(() => count(d.writer, 'reconciler.drift_detected'), { timeout: 5_000 }).toBe(1);
    } finally {
      await d.stop();
    }
  });
});
