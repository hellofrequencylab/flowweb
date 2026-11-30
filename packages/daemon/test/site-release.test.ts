// FW-C-181: the parts of publish and undo the probe does not reach: a publish cut short by a crash,
// a live site changed outside FlowWeb, and a slot nobody is holding any more.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeSite, guardSite } from '@fw/adapters';
import type { Policy } from '@fw/policy';
import { describe, expect, test } from 'vitest';
import { listReleases, publishProposal, type ReleaseEvent, type SiteApproval } from '../src/sites/release.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const NOW = Date.parse('2026-12-01T10:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const policy = {
  rules: [
    {
      id: 'pol_0130',
      priority: 130,
      effect: 'ask',
      tier: 'L3',
      reason: 'ask',
      match: { action_class: ['publish_external'], environment: ['production'] },
    },
  ],
  matrix: { publish_external: { production: { default: 'L3', cap: 'L3' } } },
  roles: {},
  path_sets: {},
  max_global_tier: 'L3',
  budgets: {},
  path: 'test',
} as unknown as Policy;
const remote = {
  surface: 'flowweb.app',
  action_classes: ['publish_external'],
  target_kinds: ['site_copy', 'site_release'],
  approver_roles: ['owner', 'admin'],
  step_up_methods: ['passkey', 'totp'],
  ttl_minutes: 60,
  on_timeout: 'deny',
  single_use: true,
  bind: ['site_id', 'copy_id', 'content_hash'],
  no_self_approval: true,
  agents_may_approve: false,
};

async function setup() {
  const home = mkdtempSync(join(tmpdir(), 'fw-release-unit-'));
  const fake = createFakeSite({ files: { 'a.txt': 'v0' } });
  const site = guardSite(fake);
  const events: ReleaseEvent[] = [];
  const ctx = {
    home,
    site_id: 'prj_shop',
    site,
    policy,
    remote,
    now: () => new Date(NOW),
    onEvent: (e: ReleaseEvent) => events.push(e),
  };
  let n = 0;
  const preview = async (text: string) => {
    const copy = await site.createCopy(text);
    await site.writeFiles(copy.id, new Map([['a.txt', enc(text)]]));
    return { copy_id: copy.id, content_hash: await site.contentHash(copy.id), proposed_by: 'helper@x.test' };
  };
  const approve = (t: { copy_id: string; content_hash: string }): SiteApproval => ({
    id: `a-${++n}`,
    surface: 'flowweb.app',
    action: 'publish',
    site_id: 'prj_shop',
    copy_id: t.copy_id,
    content_hash: t.content_hash,
    approver: 'admin@x.test',
    approver_role: 'admin',
    method: 'passkey',
    step_up_at: iso(NOW),
    approved_at: iso(NOW),
    expires_at: iso(NOW + 3_600_000),
  });
  const leaveSlot = (entry: Record<string, unknown>, expires_at: string) => {
    mkdirSync(join(home, 'sites', 'prj_shop'), { recursive: true });
    writeFileSync(
      join(home, 'sites', 'prj_shop', 'publish-slot.json'),
      JSON.stringify({ entry, expires_at }),
    );
  };
  return { home, fake, ctx, events, preview, approve, leaveSlot };
}

describe('site releases', () => {
  test('a publish cut short after the copy went live is recorded by the next one', async () => {
    const s = await setup();
    const p = await s.preview('v1');
    await s.fake.publish(p.copy_id); // the platform call landed, then the process died
    s.leaveSlot(
      {
        kind: 'publish',
        ...p,
        published_at: iso(NOW - 3_600_000),
        approved_by: 'admin@x.test',
        method: 'totp',
        approval_id: 'lost',
        restores: null,
        recovered: false,
      },
      iso(NOW - 1000),
    );
    const q = await s.preview('v2');
    await publishProposal(s.ctx, q, s.approve(q));
    const log = listReleases(s.home, 'prj_shop');
    expect(log.map((r) => [r.kind, r.copy_id, r.recovered])).toEqual([
      ['publish', p.copy_id, true],
      ['publish', q.copy_id, false],
    ]);
    expect(s.events.some((e) => e.type === 'site.release.recovered')).toBe(true);
  });

  test('a stale slot whose copy never went live is dropped; a fresh one is busy', async () => {
    const s = await setup();
    const p = await s.preview('v1');
    const entry = {
      kind: 'publish',
      ...p,
      published_at: iso(NOW),
      approved_by: 'a',
      method: 'totp',
      approval_id: 'x',
      restores: null,
      recovered: false,
    };
    s.leaveSlot(entry, iso(NOW + 60_000));
    await expect(publishProposal(s.ctx, p, s.approve(p))).rejects.toMatchObject({ code: 'RELEASE_BUSY' });
    s.leaveSlot(entry, iso(NOW - 1));
    await publishProposal(s.ctx, p, s.approve(p));
    expect(listReleases(s.home, 'prj_shop').map((r) => r.kind)).toEqual(['baseline', 'publish']);
  });

  test('a live site changed outside FlowWeb is kept as a release before the next publish', async () => {
    const s = await setup();
    const p = await s.preview('v1');
    await publishProposal(s.ctx, p, s.approve(p));
    const outside = await s.preview('made in the platform admin');
    await s.fake.publish(outside.copy_id);
    const q = await s.preview('v2');
    await publishProposal(s.ctx, q, s.approve(q));
    expect(listReleases(s.home, 'prj_shop').map((r) => [r.kind, r.copy_id])).toEqual([
      ['baseline', 'copy-1'],
      ['publish', p.copy_id],
      ['baseline', outside.copy_id],
      ['publish', q.copy_id],
    ]);
  });

  test('a site id that could leave the sites folder is refused', async () => {
    const s = await setup();
    const p = await s.preview('v1');
    const a = { ...s.approve(p), site_id: '../x' };
    await expect(publishProposal({ ...s.ctx, site_id: '../x' }, p, a)).rejects.toMatchObject({
      code: 'RELEASE_NOT_FOUND',
    });
    expect(() => listReleases(s.home, '../x')).toThrow();
  });
});
