// FW-C-199: the daily live-edit catch against a checkout the caller names.

import { join } from 'node:path';
import { createFakeSite, guardSite } from '@fw/adapters';
import type { Writer } from '@fw/eventlog';
import type { SiteConnection } from '@fw/ledger';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { LocalBareHost } from '../src/edge-git/local-bare-host.ts';
import { runDailyLiveEditCatch } from '../src/runtime/site-live-edits-daily.ts';
import { takeSiteSnapshot } from '../src/runtime/site-snapshot.ts';
import { initRepo, tempDir } from './git-fixtures.ts';

const NOW = new Date('2026-12-01T09:00:00Z');
const conn: SiteConnection = {
  platform: 'fake',
  site: 'shop.example',
  credential: 'crd_test0001',
  repo_url: null,
  owned_paths: [],
  connected_at: '2026-12-01T00:00:00Z',
};

describe('runDailyLiveEditCatch', () => {
  let tmp: ReturnType<typeof tempDir>;
  let events: { type: string; payload: Record<string, unknown> }[];
  let writer: Writer;
  beforeEach(() => {
    tmp = tempDir();
    events = [];
    writer = { appendEvent: (e: (typeof events)[number]) => events.push(e) } as unknown as Writer;
  });
  afterEach(() => tmp.cleanup());

  test('a named checkout is used instead of a mirror, against the branch asked for', async () => {
    const host = await LocalBareHost.init(join(tmp.path, 'remote.git'));
    const { repo } = await initRepo(join(tmp.path, 'work'), { 'layout/a.liquid': 'a1' });
    await host.pushBranch({ cwd: repo, branch: 'main' });
    const site = guardSite(createFakeSite({ files: { 'layout/a.liquid': 'a2', '../x': 'bad' } }));
    await takeSiteSnapshot(tmp.path, 'shop', site, { now: NOW });

    const rs = await runDailyLiveEditCatch(tmp.path, writer, {
      connections: { shop: conn },
      now: NOW,
      repoDirOf: () => repo,
      gitHost: host,
    });
    expect(rs).toMatchObject([{ outcome: 'raised', skipped: ['../x'] }]);
    expect((await host.listPullRequests())[0]?.title).toContain('shop.example');
    // one event for the edit, one for the file that was left out
    expect(events.map((e) => e.type).sort()).toEqual(['reconciler.drift_detected', 'system.health_degraded']);
    expect(events.find((e) => e.type === 'reconciler.drift_detected')?.payload).toMatchObject({
      kind: 'site_live_edit',
      site_id: 'shop',
      changed: 1,
    });
  });

  test('a repository that cannot be read is a failure, not a pull request', async () => {
    const site = guardSite(createFakeSite({ files: { 'layout/a.liquid': 'a2' } }));
    await takeSiteSnapshot(tmp.path, 'shop', site, { now: NOW });
    const rs = await runDailyLiveEditCatch(tmp.path, writer, {
      connections: { shop: conn },
      now: new Date('2026-12-01T10:00:00Z'),
      repoDirOf: () => join(tmp.path, 'nowhere'),
    });
    expect(rs).toMatchObject([{ outcome: 'failed' }]);
    expect(events).toMatchObject([
      { type: 'system.health_degraded', payload: { component: 'site_live_edits' } },
    ]);
  });
});
