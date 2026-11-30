// Probe for FW-C-180 (Propose: a playground's changes become a pull request, a preview copy and an
// approval ask that all name the same content): `pnpm probe sites/propose`. Tier 0.
// Surfaces: proposeSiteChange, readProposal, listProposals, sitePayloadHash, liveBaseHash and
// LocalBareHost from packages/daemon/src/index.ts; createFakeSite and guardSite from
// packages/adapters/src/index.ts. Runs against the in-memory fake site and a local bare repository.
// Proves:
//   1. A proposal opens a pull request holding exactly the changed files, makes a preview copy that is
//      live plus those changes, and saves an approval ask bound to that preview's content hash, needing
//      a second factor, single use, denied on timeout. The live site and the playground do not change.
//   2. Client-owned files are never proposed (the preview keeps live's version) and a file missing from
//      the playground is kept: nothing is deleted.
//   3. The approval ask turns into a grant that publishes the preview once; a write to the preview
//      after the proposal makes that grant stale.
//   4. Refusals leave nothing behind (no copy, no pull request, no record) and each is reported: a
//      viewer, the live copy passed as a playground, no changes, a secret in a changed file, a failing
//      caller check, and a live site that moved since the playground was reset.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { createFakeSite, guardSite } from '../../packages/adapters/src/index.ts';
import {
  LocalBareHost,
  listProposals,
  liveBaseHash,
  type ProposeEvent,
  proposeSiteChange,
  readProposal,
  sitePayloadHash,
} from '../../packages/daemon/src/index.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b?: Uint8Array) => (b ? new TextDecoder().decode(b) : undefined);
const LIVE = {
  'layout/theme.liquid': '<html>',
  'sections/old.liquid': 'old',
  'templates/index.json': '{"order":["hero"]}',
};
const helper = { id: 'toni@example.com', name: 'Toni', role: 'helper' };
// Sign-in emails arrive in any case; the record keeps the lower-case form the approver is compared with.
const typed = { ...helper, id: ' Toni@Example.com ' };

async function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'fw-probe-propose-')));
  const host = await LocalBareHost.init(join(dir, 'site.git'));
  const cwd = join(dir, 'checkout');
  const g = (...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...a], {
      cwd,
      encoding: 'utf8',
    });
  execFileSync('git', ['init', '--quiet', '-b', 'main', cwd]);
  g('commit', '--quiet', '--allow-empty', '-m', 'live site');
  await host.pushBranch({ cwd, branch: 'main' });
  const raw = createFakeSite({ files: LIVE });
  const site = guardSite(raw, { ownedPaths: ['templates/*.json'] });
  const playground = await raw.createCopy('Toni playground', (await site.liveCopy()).id);
  const events: ProposeEvent[] = [];
  const base = {
    site,
    site_id: 'acme',
    playground_copy_id: playground.id,
    proposer: typed,
    title: 'New banner',
    repo: { cwd, host },
    fwHome: join(dir, 'home'),
    onEvent: (e: ProposeEvent) => events.push(e),
  };
  return { raw, site, host, cwd, g, playground, events, base };
}

describe('FW-C-180 propose a playground change', () => {
  test('1. one proposal is a pull request, a preview copy and an approval ask for the same content', async () => {
    const { raw, site, host, g, playground, events, base } = await setup();
    const live = await site.liveCopy();
    const liveBefore = await site.contentHash(live.id);
    await raw.writeFiles(playground.id, new Map([['sections/banner.liquid', enc('hi')], ['layout/theme.liquid', enc('<html lang>')]]));
    const mineBefore = await site.contentHash(playground.id);

    const p = await proposeSiteChange({ ...base, note: 'For the sale' });

    expect(p.files).toEqual([
      { path: 'layout/theme.liquid', change: 'changed' },
      { path: 'sections/banner.liquid', change: 'added' },
    ]);
    const pr = await host.getPrStatus(p.pr.number);
    expect(pr).toMatchObject({ state: 'open', base: 'main', head: p.pr.branch, head_sha: p.pr.head_sha });
    g('fetch', '--quiet', host.remoteUrl, p.pr.branch);
    expect(g('diff', '--name-only', 'main', 'FETCH_HEAD').trim().split('\n')).toEqual(p.files.map((f) => f.path));
    expect(g('show', 'FETCH_HEAD:sections/banner.liquid')).toBe('hi');

    expect(p.preview.copy_id).not.toBe(playground.id);
    const preview = await site.readFiles(p.preview.copy_id);
    expect(dec(preview.get('sections/banner.liquid'))).toBe('hi');
    expect(dec(preview.get('sections/old.liquid'))).toBe('old');
    expect(p.preview.content_hash).toBe(await site.contentHash(p.preview.copy_id));
    expect(p.preview.preview_url).toBeTruthy();

    const bind = { site_id: 'acme', copy_id: p.preview.copy_id, content_hash: p.preview.content_hash };
    expect(p.approval).toMatchObject({
      action_class: 'publish_external',
      environment: 'production',
      tier: 'L3',
      subject: { kind: 'site_copy', ref: p.preview.copy_id },
      bind,
      payload_hash: sitePayloadHash(bind),
      head_sha: p.pr.head_sha,
      step_up: { required: true },
      default_on_timeout: 'deny',
      single_use: true,
      no_self_approval: true,
      proposer_id: helper.id,
      status: 'pending',
    });
    expect(p.approval.id).toMatch(/^apr_[0-9A-Za-z]{4,40}$/);
    expect(Date.parse(p.approval.expires_at) - Date.parse(p.approval.requested_at)).toBe(60 * 60_000);

    expect(await site.contentHash(live.id)).toBe(liveBefore);
    expect((await site.liveCopy()).id).toBe(live.id);
    expect(await site.contentHash(playground.id)).toBe(mineBefore);
    expect(readProposal(base.fwHome, 'acme', p.id)).toEqual(p);
    expect(listProposals(base.fwHome, 'acme').map((x) => x.id)).toEqual([p.id]);
    expect(events.map((e) => e.type)).toEqual(['site.proposed']);
  });

  test('2. client-owned files are not proposed and nothing is deleted', async () => {
    const { raw, site, playground, base } = await setup();
    // The playground changed a client-owned file, added one of its own, and lacks a file live gained since.
    await raw.writeFiles(
      playground.id,
      new Map([['templates/index.json', enc('{"order":[]}')], ['sections/new.liquid', enc('n')]]),
    );
    await raw.writeFiles((await site.liveCopy()).id, new Map([['sections/keep.liquid', enc('keep')]]));

    const p = await proposeSiteChange(base);
    expect(p.files).toEqual([{ path: 'sections/new.liquid', change: 'added' }]);
    expect(p.skipped_owned).toEqual(['templates/index.json']);
    expect(p.kept_from_live).toEqual(['sections/keep.liquid']);
    const preview = await site.readFiles(p.preview.copy_id);
    expect(dec(preview.get('templates/index.json'))).toBe(LIVE['templates/index.json']);
    expect(dec(preview.get('sections/keep.liquid'))).toBe('keep');
    for (const path of Object.keys(LIVE)) expect(preview.has(path)).toBe(true);
  });

  test('3. the ask becomes a grant that publishes the preview once, and goes stale on a later write', async () => {
    const { raw, site, playground, base } = await setup();
    await raw.writeFiles(playground.id, new Map([['sections/banner.liquid', enc('hi')]]));
    const p = await proposeSiteChange(base);
    const grant = {
      grant_id: p.approval.id,
      copy_id: p.approval.bind.copy_id,
      content_hash: p.approval.bind.content_hash,
      expires_at: p.approval.expires_at,
    };
    await site.writeFiles(p.preview.copy_id, new Map([['sections/banner.liquid', enc('sneaky')]]));
    await expect(site.publish(p.preview.copy_id, grant)).rejects.toMatchObject({ code: 'SITE_GRANT_STALE' });
    await site.writeFiles(p.preview.copy_id, new Map([['sections/banner.liquid', enc('hi')]]));
    await site.publish(p.preview.copy_id, grant);
    expect((await site.liveCopy()).id).toBe(p.preview.copy_id);
  });

  test('4. a refusal leaves nothing behind and is reported', async () => {
    const { raw, site, host, playground, events, base } = await setup();
    const live = await site.liveCopy();
    const refused = async (over: object, code: string) => {
      const copies = (await site.listCopies()).length;
      await expect(proposeSiteChange({ ...base, ...over })).rejects.toMatchObject({ code });
      expect((await site.listCopies()).length, code).toBe(copies);
      expect(await host.listPullRequests(), code).toEqual([]);
      expect(listProposals(base.fwHome, 'acme'), code).toEqual([]);
      expect(events.at(-1), code).toMatchObject({ type: 'site.propose_refused', code });
    };
    await refused({}, 'PROPOSE_NOTHING');
    await raw.writeFiles(playground.id, new Map([['sections/banner.liquid', enc('hi')]]));
    await refused({ proposer: { ...helper, role: 'viewer' } }, 'PROPOSE_ROLE');
    await refused({ playground_copy_id: live.id }, 'PROPOSE_NOT_A_COPY');
    await refused({ title: ' ' }, 'PROPOSE_BAD_INPUT');
    await refused(
      { checks: [() => ({ check: 'theme check', ok: false, detail: 'banner.liquid: unclosed tag' })] },
      'PROPOSE_CHECKS_FAILED',
    );
    await raw.writeFiles(playground.id, new Map([['assets/app.js', enc(`const k = "${'ghp_'}${'a'.repeat(36)}";`)]]));
    await refused({}, 'PROPOSE_CHECKS_FAILED');

    const moved = createFakeSite({ files: LIVE });
    const site2 = guardSite(moved, { ownedPaths: ['templates/*.json'] });
    const live2 = (await site2.liveCopy()).id;
    const play2 = await moved.createCopy('p', live2);
    const before = await liveBaseHash(site2);
    await moved.writeFiles(play2.id, new Map([['sections/banner.liquid', enc('hi')]]));
    await moved.writeFiles(live2, new Map([['templates/index.json', enc('{"order":["sale"]}')]]));
    expect(await liveBaseHash(site2)).toBe(before); // a client-owned edit on live does not count
    await moved.writeFiles(live2, new Map([['layout/theme.liquid', enc('<html new>')]]));
    const copies = (await site2.listCopies()).length;
    await expect(
      proposeSiteChange({ ...base, site: site2, playground_copy_id: play2.id, expected_live_hash: before }),
    ).rejects.toMatchObject({ code: 'PROPOSE_LIVE_MOVED' });
    expect((await site2.listCopies()).length).toBe(copies);
  });
});
