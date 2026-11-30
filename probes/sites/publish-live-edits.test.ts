// Probe for FW-C-206 (no publish over a client's live edit that was raised and then closed without
// merging): `pnpm probe sites/publish-live-edits`. Tier 0.
// Surfaces: publishProposal and restoreRelease from packages/daemon/src/sites/release.ts, the fake site
// behind guardSite, the real contracts-core/core-policy.yaml, and the daily live-edit record
// ($FW_HOME/sites/<site>/live-edits/<day>.json) with a stand-in git host that lists pull requests.
// Proves: (1) with no record, or a newest record that found no live edits, publishing works; (2) when
// the newest record raised a pull request that is open or merged, publishing works; (3) when that pull
// request was closed without merging, publishing is refused, reported, and the live site does not
// change; (4) when the pull request cannot be looked up (no git host, a failing host, no such pull
// request, an unreadable record), publishing is refused; (5) an older closed pull request does not
// block once a newer record is clear; (6) undo is never blocked by this.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from 'vitest';
import { createFakeSite, type FakeSite, guardSite } from '../../packages/adapters/src/index.ts';
import {
  listReleases,
  publishProposal,
  restoreRelease,
  type SiteApproval,
} from '../../packages/daemon/src/sites/release.ts';
import { loadPolicy } from '../../packages/policy/src/index.ts';

const root = join(import.meta.dirname, '..', '..');
const policyPath = join(root, 'contracts-core', 'core-policy.yaml');
const { parse } = createRequire(join(root, 'packages', 'policy', 'package.json'))('yaml') as {
  parse: (s: string) => any;
};
const policy = loadPolicy(policyPath);
const remote = parse(readFileSync(policyPath, 'utf8')).approvals.remote;
const SITE = 'prj_acme';
const NOW = Date.parse('2026-12-03T10:00:00Z');
const BRANCH = 'live-edits/acme/0123456789ab-abcdef0';
const PR_URL = 'https://git.example/acme/theme/pull/7';

let home: string;
let fake: FakeSite;
let n = 0;
const events: { type: string; code?: string; detail: string }[] = [];
type Pr = { number: number; head: string; state: string };
const hostWith = (prs: Pr[]) => ({ listPullRequests: async () => prs });
const pr = (state: string, head = BRANCH): Pr => ({ number: 7, head, state });

const ctx = (gitHost?: unknown) => ({
  ...{ home, site_id: SITE, site: guardSite(fake), policy, remote },
  ...(gitHost ? { gitHost } : {}),
  now: () => new Date(NOW),
  onEvent: (e: { type: string; code?: string; detail: string }) => events.push(e),
});
const record = (day: string, body: unknown) => {
  const dir = join(home, 'sites', SITE, 'live-edits');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${day}.json`), typeof body === 'string' ? body : JSON.stringify(body));
};
const raised = (outcome = 'raised') => ({ format: 1, site_id: SITE, outcome, branch: BRANCH, pr_url: PR_URL });
const liveId = async () => (await fake.listCopies()).find((c) => c.role === 'live')!.id;
async function preview(text: string) {
  const g = guardSite(fake);
  const copy = await g.createCopy(`Preview ${text}`);
  await g.writeFiles(copy.id, new Map([['sections/hero.liquid', new TextEncoder().encode(text)]]));
  return { copy_id: copy.id, content_hash: await g.contentHash(copy.id), proposed_by: 'helper@acme.test' };
}
const approve = (t: { copy_id: string; content_hash: string }, action: 'publish' | 'undo' = 'publish') =>
  ({
    ...{ id: `a-${++n}`, surface: 'flowweb.app', action, site_id: SITE },
    ...{ copy_id: t.copy_id, content_hash: t.content_hash },
    ...{ approver: 'admin@acme.test', approver_role: 'admin', method: 'totp' },
    ...{ step_up_at: new Date(NOW).toISOString(), approved_at: new Date(NOW).toISOString() },
    expires_at: new Date(NOW + 3_600_000).toISOString(),
  }) as SiteApproval;
const code = async (p: Promise<unknown>) =>
  p.then(
    () => 'published',
    (e: { code?: string }) => e.code ?? String(e),
  );
const tryPublish = async (gitHost?: unknown) => {
  const p = await preview(`v${n}`);
  return code(publishProposal(ctx(gitHost), p, approve(p)));
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'fw-live-edits-gate-'));
  fake = createFakeSite({ files: { 'sections/hero.liquid': 'v0' } });
  events.length = 0;
});

describe('FW-C-206 publishing waits for unmerged live edits', () => {
  test('1. no record, or a newest record with no live edits, lets a publish through', async () => {
    expect(await tryPublish()).toBe('published');
    record('2026-12-02', { format: 1, site_id: SITE, outcome: 'none', branch: null });
    expect(await tryPublish()).toBe('published');
  });

  test('2. an open or merged live-edits pull request lets a publish through', async () => {
    record('2026-12-02', raised());
    expect(await tryPublish(hostWith([pr('open')]))).toBe('published');
    record('2026-12-03', raised('known'));
    expect(await tryPublish(hostWith([pr('merged')]))).toBe('published');
  });

  test('3. a live-edits pull request closed without merging stops the publish', async () => {
    const before = await liveId();
    for (const outcome of ['raised', 'known']) {
      events.length = 0;
      record('2026-12-02', raised(outcome));
      expect(await tryPublish(hostWith([pr('closed')]))).toBe('RELEASE_LIVE_EDITS');
      const e = events.find((x) => x.type === 'site.release.refused' && x.code === 'RELEASE_LIVE_EDITS');
      expect(e?.detail).toContain(PR_URL);
    }
    expect(await liveId()).toBe(before);
    expect(fake.calls.some((c) => c.op === 'publish')).toBe(false);
  });

  test('4. when the pull request cannot be checked, the publish is refused', async () => {
    const before = await liveId();
    record('2026-12-02', raised());
    const failing = {
      listPullRequests: async () => {
        throw new Error('host down');
      },
    };
    for (const host of [undefined, failing, hostWith([]), hostWith([pr('open', 'live-edits/acme/other')])])
      expect(await tryPublish(host)).toBe('RELEASE_LIVE_EDITS');
    record('2026-12-03', '{ not json');
    expect(await tryPublish(hostWith([pr('merged')]))).toBe('RELEASE_LIVE_EDITS');
    expect(await liveId()).toBe(before);
  });

  test('5. an older closed pull request does not block once a newer check is clear', async () => {
    record('2026-12-01', raised());
    record('2026-12-02', { format: 1, site_id: SITE, outcome: 'none', branch: null });
    expect(await tryPublish(hostWith([pr('closed')]))).toBe('published');
  });

  test('6. undo is not blocked', async () => {
    const before = await liveId();
    const p = await preview('v1');
    await publishProposal(ctx(), p, approve(p));
    record('2026-12-02', raised());
    const base = listReleases(home, SITE)[0]!;
    await restoreRelease(ctx(hostWith([pr('closed')])), base.id, approve(base, 'undo'));
    expect(await liveId()).toBe(before);
  });
});
