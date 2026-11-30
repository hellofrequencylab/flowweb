// Probe for FW-C-181 (publish and undo, one at a time per site, every release kept):
// `pnpm probe sites/publish-undo`. Tier 0.
// Surfaces: publishProposal, restoreRelease and listReleases from packages/daemon/src/sites/release.ts,
// run against the fake site platform behind guardSite, with the real contracts-core/core-policy.yaml.
// Proves: (1) an approved preview goes live and the old live copy is kept and recorded; (2) every
// approval the policy does not allow is refused and the live site does not change; (3) a copy edited
// after it was approved does not go live; (4) an approval works once, also after a restart; (5) two
// publishes cannot run at once on one site; (6) undo puts the previous release back with its own
// approval; (7) every release is kept, and an edited record stops publishing; (8) without the policy's
// publish rule or its flowweb.app approvals block nothing goes live.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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

const enc = (s: string) => new TextEncoder().encode(s);
const T0 = Date.parse('2026-12-01T10:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const SITE = 'acme-store';

let home: string;
let fake: FakeSite;
let clock: number;
let n = 0;
const events: { type: string; code?: string }[] = [];

const ctx = (over: Record<string, unknown> = {}) => ({
  ...{ home, site_id: SITE, site: guardSite(fake), policy, remote },
  now: () => new Date(clock),
  onEvent: (e: { type: string; code?: string }) => events.push(e),
  ...over,
});
const liveId = async () => (await fake.listCopies()).find((c) => c.role === 'live')!.id;
/** A preview copy with one change, as Propose would hand it over. */
async function preview(text: string, proposed_by = 'helper@acme.test') {
  const g = guardSite(fake);
  const copy = await g.createCopy(`Preview ${text}`);
  await g.writeFiles(copy.id, new Map([['sections/hero.liquid', enc(text)]]));
  return { copy_id: copy.id, content_hash: await g.contentHash(copy.id), proposed_by };
}
const approve = (
  t: { copy_id: string; content_hash: string },
  over: Partial<SiteApproval> = {},
): SiteApproval => ({
  ...{ id: `a-${++n}`, surface: 'flowweb.app', action: 'publish', site_id: SITE },
  ...{ copy_id: t.copy_id, content_hash: t.content_hash },
  ...{ approver: 'admin@acme.test', approver_role: 'admin', method: 'totp' },
  ...{ step_up_at: iso(clock), approved_at: iso(clock), expires_at: iso(clock + 60 * 60_000) },
  ...over,
});
const code = async (p: Promise<unknown>) =>
  p.then(
    () => 'no refusal',
    (e: { code?: string }) => e.code ?? String(e),
  );

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'fw-release-'));
  fake = createFakeSite({ files: { 'sections/hero.liquid': 'v0', 'config/settings_data.json': '{}' } });
  clock = T0;
  events.length = 0;
});

describe('FW-C-181 publish and undo', () => {
  test('1. an approved preview goes live and the old live copy is kept and recorded', async () => {
    const before = await liveId();
    const p = await preview('v1');
    const rel = await publishProposal(ctx(), p, approve(p));
    expect(await liveId()).toBe(p.copy_id);
    expect((await fake.listCopies()).some((c) => c.id === before && c.role === 'copy')).toBe(true);
    const log = listReleases(home, SITE);
    expect(log.map((r) => [r.kind, r.copy_id, r.current])).toEqual([
      ['baseline', before, false],
      ['publish', p.copy_id, true],
    ]);
    expect(log[1]).toMatchObject({ id: rel.id, content_hash: p.content_hash, approved_by: 'admin@acme.test' });
    expect(events.some((e) => e.type === 'site.release.published')).toBe(true);
  });

  test('2. an approval the policy does not allow is refused and the live site does not change', async () => {
    const before = await liveId();
    const p = await preview('v1');
    const other = await preview('other');
    const old = { step_up_at: iso(T0 - 61 * 60_000), approved_at: iso(T0 - 61 * 60_000) };
    const wrong = (o: Partial<SiteApproval>): [string, Partial<SiteApproval>] => ['RELEASE_APPROVAL', o];
    const bad: [string, Partial<SiteApproval>][] = [
      ...[{ approver_role: 'helper' }, { approver_role: 'viewer' }, { method: 'deck_click' }].map(wrong),
      ...[{ step_up_at: '' }, { surface: 'local' }, { action: 'undo' as const }].map(wrong),
      ...[{ site_id: 'another-store' }, { copy_id: other.copy_id }, { content_hash: other.content_hash }].map(wrong),
      ['RELEASE_SELF_APPROVAL', { approver: 'Helper@Acme.test' }],
      ['RELEASE_APPROVAL_EXPIRED', { ...old, expires_at: iso(T0 - 60_000) }],
      // Claims four hours; the policy gives 60 minutes from the moment of approval.
      ['RELEASE_APPROVAL_EXPIRED', { ...old, expires_at: iso(T0 + 180 * 60_000) }],
    ];
    for (const [want, over] of bad) {
      events.length = 0;
      expect(await code(publishProposal(ctx(), p, approve(p, over))), JSON.stringify(over)).toBe(want);
      expect(events.some((e) => e.type === 'site.release.refused' && e.code === want)).toBe(true);
    }
    expect(await liveId()).toBe(before);
    expect(fake.calls.some((c) => c.op === 'publish')).toBe(false);
  });

  test('3. a copy edited after it was approved does not go live', async () => {
    const before = await liveId();
    const p = await preview('v1');
    const a = approve(p);
    await guardSite(fake).writeFiles(p.copy_id, new Map([['sections/hero.liquid', enc('sneaked in')]]));
    expect(await code(publishProposal(ctx(), p, a))).toBe('SITE_GRANT_STALE');
    expect(await liveId()).toBe(before);
  });

  test('4. an approval works once, even after a restart', async () => {
    const p = await preview('v1');
    const a = approve(p);
    await publishProposal(ctx(), p, a);
    const q = await preview('v2');
    // A fresh guard and context stand in for a restarted fwd: nothing is remembered in memory.
    expect(await code(publishProposal(ctx(), q, { ...approve(q), id: a.id }))).toBe('RELEASE_APPROVAL_USED');
    expect(await liveId()).toBe(p.copy_id);
  });

  test('5. two publishes cannot run at the same time on one site', async () => {
    const p = await preview('v1');
    const q = await preview('v2');
    let open = () => {};
    const gate = new Promise<void>((r) => {
      open = r;
    });
    const slow = { ...fake, publish: async (id: string) => gate.then(() => fake.publish(id)) };
    const first = publishProposal(ctx({ site: guardSite(slow) }), p, approve(p));
    await new Promise((r) => setTimeout(r, 50));
    expect(await code(publishProposal(ctx(), q, approve(q)))).toBe('RELEASE_BUSY');
    open();
    await first;
    expect(await liveId()).toBe(p.copy_id);
    // A slot left behind by a crash is taken over once its time limit has passed.
    const slot = join(home, 'sites', SITE, 'publish-slot.json');
    writeFileSync(slot, JSON.stringify({ approval_id: 'lost', expires_at: clock + 1000 }));
    expect(await code(publishProposal(ctx(), q, approve(q)))).toBe('RELEASE_BUSY');
    writeFileSync(slot, JSON.stringify({ approval_id: 'lost', expires_at: clock - 1 }));
    await publishProposal(ctx(), q, approve(q));
    expect(await liveId()).toBe(q.copy_id);
  });

  test('6. undo puts the previous release back, with its own approval', async () => {
    const before = await liveId();
    const p = await preview('v1');
    await publishProposal(ctx(), p, approve(p));
    const [base, current] = listReleases(home, SITE);
    const target = { copy_id: base!.copy_id, content_hash: base!.content_hash };

    expect(await code(restoreRelease(ctx(), base!.id, approve(target)))).toBe('RELEASE_APPROVAL');
    expect(await code(restoreRelease(ctx(), 'rel_9999', approve(target, { action: 'undo' })))).toBe(
      'RELEASE_NOT_FOUND',
    );
    expect(await code(restoreRelease(ctx(), current!.id, approve(p, { action: 'undo' })))).toBe(
      'RELEASE_CURRENT',
    );
    expect(await liveId()).toBe(p.copy_id);

    // The one admin who approved the publish may also take it back: the old release was live before.
    const undone = await restoreRelease(ctx(), base!.id, approve(target, { action: 'undo' }));
    expect(await liveId()).toBe(before);
    expect(undone).toMatchObject({ kind: 'undo', copy_id: before, restores: base!.id });
    expect(listReleases(home, SITE).map((r) => r.kind)).toEqual(['baseline', 'publish', 'undo']);

    // A kept release whose copy was edited since it was live is not put back.
    await guardSite(fake).writeFiles(p.copy_id, new Map([['sections/hero.liquid', enc('edited later')]]));
    const stale = { copy_id: p.copy_id, content_hash: current!.content_hash };
    expect(await code(restoreRelease(ctx(), current!.id, approve(stale, { action: 'undo' })))).toBe(
      'SITE_GRANT_STALE',
    );
    expect(await liveId()).toBe(before);
  });

  test('7. every release is kept, and an edited record stops publishing', async () => {
    const p = await preview('v1');
    await publishProposal(ctx(), p, approve(p));
    const outside = await preview('made in the platform admin');
    await fake.publish(outside.copy_id); // someone made a copy live without FlowWeb
    const q = await preview('v2');
    await publishProposal(ctx(), q, approve(q));
    const log = listReleases(home, SITE);
    expect(log.map((r) => r.kind)).toEqual(['baseline', 'publish', 'baseline', 'publish']);
    expect(log[2]!.copy_id).toBe(outside.copy_id);
    const ids = (await fake.listCopies()).map((c) => c.id);
    for (const r of log) expect(ids).toContain(r.copy_id);
    for (let i = 1; i < log.length; i++) expect(log[i]!.prev_hash).toBe(log[i - 1]!.hash);

    const file = join(home, 'sites', SITE, 'releases.jsonl');
    writeFileSync(file, readFileSync(file, 'utf8').replace('admin@acme.test', 'someone@else.test'));
    expect(() => listReleases(home, SITE)).toThrow();
    const r = await preview('v3');
    expect(await code(publishProposal(ctx(), r, approve(r)))).toBe('RELEASE_LOG');
    expect(await liveId()).toBe(q.copy_id);
  });

  test('8. without the policy rule or the flowweb.app approvals block nothing goes live', async () => {
    const before = await liveId();
    const p = await preview('v1');
    const noRule = { ...policy, rules: policy.rules.filter((r) => r.id !== 'pol_0130') };
    expect(await code(publishProposal(ctx({ policy: noRule }), p, approve(p)))).toBe('RELEASE_POLICY');
    for (const block of [undefined, {}, { ...remote, approver_roles: [] }, { ...remote, single_use: false }])
      expect(await code(publishProposal(ctx({ remote: block }), p, approve(p)))).toBe('RELEASE_POLICY');
    expect(await liveId()).toBe(before);
  });
});
