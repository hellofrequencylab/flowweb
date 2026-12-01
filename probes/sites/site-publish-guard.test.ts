// Probe for FW-C-208 (publishing from the client page checks for live-site edits still waiting):
// `pnpm probe sites/site-publish-guard`. Tier 0.
// Surfaces: createSiteHost from packages/daemon/src/sites/site-host.ts (what fwd's publish route calls),
// on a fresh FW_HOME set up with the fw CLI, with the in-memory fake site behind the guard and a
// stand-in git host that lists the site repository's pull requests.
// Proves:
//   1. With live-site edits raised as a pull request that was closed without merging, publish from
//      the client page is refused with RELEASE_LIVE_EDITS and the live site does not change.
//   2. When the site repository's pull requests cannot be read, publish is refused the same way.
//   3. Once that pull request is merged, the same approved proposal publishes.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createFakeSite, type FakeSite, guardSite } from '../../packages/adapters/src/index.ts';
import { createSiteHost } from '../../packages/daemon/src/sites/site-host.ts';
import { openStore } from '../../packages/eventlog/src/index.ts';
import { dbPath, fwJson } from '../c0/_lib.mjs';

const root = join(import.meta.dirname, '..', '..');
const home = mkdtempSync(join(tmpdir(), 'fw-site-publish-guard-'));
const T0 = Date.parse('2026-12-01T10:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const BRANCH = 'live-edits/shop/0123456789ab-abcdef0';
let fake: FakeSite;
let siteId = '';
let prs: { head: string; state: string }[] | Error = [];
let store: ReturnType<typeof openStore>;
let host: ReturnType<typeof createSiteHost>;

beforeAll(() => {
  expect(fwJson(['project', 'add', 'shop'], { home }).status).toBe(0);
  const c = fwJson(
    ['site', 'connect', 'shop', '--platform', 'fake', '--site', 'shop.example', '--credential', 'crd_shopfake'],
    { home },
  );
  expect(c.status, c.stderr).toBe(0);
  store = openStore({ path: dbPath(home), readonly: true });
  fake = createFakeSite({ files: { 'sections/hero.liquid': 'v0', 'config/settings_data.json': '{}' } });
  host = createSiteHost({
    home,
    repoRoot: root,
    reader: store.reader(),
    now: () => new Date(T0),
    platformFor: () => fake,
    gitHostFor: async () => ({
      listPullRequests: async () => {
        if (prs instanceof Error) throw prs;
        return prs;
      },
    }),
  });
});
afterAll(() => store?.close());

const liveId = async () => (await fake.listCopies()).find((c) => c.role === 'live')!.id;
async function proposal(id: string) {
  const g = guardSite(fake);
  const copy = await g.createCopy(`Preview ${id}`);
  await g.writeFiles(copy.id, new Map([['sections/hero.liquid', new TextEncoder().encode(id)]]));
  const content_hash = await g.contentHash(copy.id);
  const dir = join(home, 'sites', siteId, 'proposals');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${id}.json`),
    JSON.stringify({
      id,
      site_id: siteId,
      title: `Change ${id}`,
      note: '',
      proposer: { id: 'toni@example.test', name: 'Toni', role: 'helper' },
      preview: { copy_id: copy.id, name: copy.name, preview_url: null, content_hash },
      pr: { url: `https://example.test/pr/${id}` },
      checks: [{ check: 'x', ok: true, detail: '' }],
      created_at: iso(T0),
    }),
  );
  return { copy_id: copy.id, content_hash };
}
let n = 0;
const approval = (t: { copy_id: string; content_hash: string }) => ({
  ...{ id: `a-${++n}`, surface: 'flowweb.app', action: 'publish', site_id: siteId, ...t },
  ...{ approver: 'dan@example.test', approver_role: 'admin', method: 'totp' },
  ...{ step_up_at: iso(T0), approved_at: iso(T0), expires_at: iso(T0 + 30 * 60_000) },
});
const code = (p: Promise<unknown>) =>
  p.then(
    () => 'no refusal',
    (e: { code?: string }) => e.code ?? String(e),
  );

describe('FW-C-208 publish from the client page waits for live-site edits', () => {
  test('1. a live-edits pull request closed without merging stops the publish', async () => {
    siteId = (await host.list())[0]!.id;
    const dir = join(home, 'sites', siteId, 'live-edits');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, '2026-12-01.json'),
      JSON.stringify({ format: 1, site_id: siteId, outcome: 'raised', branch: BRANCH, pr_url: 'https://example.test/pr/9' }),
    );
    const before = await liveId();
    const t = await proposal('p1');
    prs = [{ head: BRANCH, state: 'closed' }];
    expect(await code(host.publish(siteId, 'p1', { approval: approval(t) }))).toBe('RELEASE_LIVE_EDITS');
    expect(await liveId()).toBe(before);
  });

  test('2. pull requests that cannot be read stop the publish too', async () => {
    const before = await liveId();
    const t = await proposal('p2');
    prs = new Error('host unreachable');
    expect(await code(host.publish(siteId, 'p2', { approval: approval(t) }))).toBe('RELEASE_LIVE_EDITS');
    expect(await liveId()).toBe(before);
  });

  test('3. once the live edits are merged, the approved proposal publishes', async () => {
    const t = await proposal('p3');
    prs = [{ head: BRANCH, state: 'merged' }];
    expect(await code(host.publish(siteId, 'p3', { approval: approval(t) }))).toBe('no refusal');
    expect(await liveId()).toBe(t.copy_id);
  });
});
