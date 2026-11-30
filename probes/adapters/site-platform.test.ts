// Probe for FW-C-173 (a site platform port with safety rules no adapter can skip):
// `pnpm probe adapters/site-platform`. Tier 0.
// Surfaces: createFakeSite, guardSite, siteContentHash, runSiteConformance and SiteError, exported by
// packages/adapters/src/index.ts.
// Proves:
//   1. The fake platform passes the conformance suite (one live copy, duplicate copies, scoped
//      writes, publish keeps the old live copy).
//   2. A write to the live copy is refused with SITE_LIVE_WRITE and reported as a site.refused event;
//      the live files do not change.
//   3. A write naming a client-owned file is refused; with carryOwned the live version is written
//      instead of the caller's.
//   4. An unsafe path (.., absolute) is refused.
//   5. Publish without a matching grant is refused: wrong copy, expired, stale after a write, reused.
//      A valid grant publishes once, emits site.published, and the old live copy is kept.
//   6. Neither the raw platform nor the guarded site offers any way to delete.
import { describe, expect, test } from 'vitest';
import {
  createFakeSite,
  guardSite,
  type SiteEvent,
  siteContentHash,
  runSiteConformance,
} from '../../packages/adapters/src/index.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b?: Uint8Array) => (b ? new TextDecoder().decode(b) : undefined);
const later = new Date(Date.now() + 3_600_000).toISOString();

function setup() {
  const events: SiteEvent[] = [];
  const raw = createFakeSite({
    files: { 'layout/theme.liquid': '<html>', 'templates/index.json': '{"order":["hero"]}' },
  });
  const site = guardSite(raw, { ownedPaths: ['templates/*.json'], onEvent: (e) => events.push(e) });
  return { raw, site, events };
}

describe('site platform port (FW-C-173)', () => {
  test('1. the fake platform passes the conformance suite', async () => {
    const results = await runSiteConformance(createFakeSite({ files: { 'a.txt': 'a' } }));
    expect(results.length).toBeGreaterThanOrEqual(4);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  test('2. the live copy is never written', async () => {
    const { site, events } = setup();
    const live = await site.liveCopy();
    const before = await site.contentHash(live.id);
    await expect(site.writeFiles(live.id, new Map([['layout/theme.liquid', enc('x')]]))).rejects.toMatchObject({
      code: 'SITE_LIVE_WRITE',
    });
    expect(await site.contentHash(live.id)).toBe(before);
    expect(events.some((e) => e.type === 'site.refused' && e.code === 'SITE_LIVE_WRITE')).toBe(true);
  });

  test('3. client-owned files are carried from live, never authored', async () => {
    const { site } = setup();
    const copy = await site.createCopy('playground');
    const ours = new Map([['templates/index.json', enc('{"order":[]}')]]);
    await expect(site.writeFiles(copy.id, ours)).rejects.toMatchObject({ code: 'SITE_OWNED_PATH' });
    await site.writeFiles(copy.id, new Map([...ours, ['sections/new.liquid', enc('hi')]]), { carryOwned: true });
    const files = await site.readFiles(copy.id);
    expect(dec(files.get('templates/index.json'))).toBe('{"order":["hero"]}');
    expect(dec(files.get('sections/new.liquid'))).toBe('hi');
  });

  test('4. unsafe paths are refused', async () => {
    const { site } = setup();
    const copy = await site.createCopy('playground');
    for (const p of ['../x', '/etc/x', 'a/../../b'])
      await expect(site.writeFiles(copy.id, new Map([[p, enc('x')]]))).rejects.toMatchObject({
        code: 'SITE_BAD_PATH',
      });
  });

  test('5. publishing needs a grant for exactly this content, once', async () => {
    const { site, events } = setup();
    const oldLive = await site.liveCopy();
    const copy = await site.createCopy('release');
    await site.writeFiles(copy.id, new Map([['sections/new.liquid', enc('v1')]]));
    const hash = await site.contentHash(copy.id);
    const grant = { grant_id: 'g1', copy_id: copy.id, content_hash: hash, expires_at: later };

    await expect(site.publish(copy.id, { ...grant, copy_id: oldLive.id })).rejects.toMatchObject({
      code: 'SITE_GRANT_MISMATCH',
    });
    await expect(
      site.publish(copy.id, { ...grant, expires_at: new Date(Date.now() - 1000).toISOString() }),
    ).rejects.toMatchObject({ code: 'SITE_GRANT_EXPIRED' });

    await site.writeFiles(copy.id, new Map([['sections/new.liquid', enc('v2')]]));
    await expect(site.publish(copy.id, grant)).rejects.toMatchObject({ code: 'SITE_GRANT_STALE' });

    const fresh = { ...grant, grant_id: 'g2', content_hash: await site.contentHash(copy.id) };
    await site.publish(copy.id, fresh);
    expect((await site.liveCopy()).id).toBe(copy.id);
    const kept = (await site.listCopies()).find((c) => c.id === oldLive.id);
    expect(kept?.role).toBe('copy');
    expect(events.some((e) => e.type === 'site.published' && e.copy_id === copy.id)).toBe(true);

    const again = await site.createCopy('another');
    await expect(
      site.publish(again.id, { ...fresh, copy_id: again.id, content_hash: await site.contentHash(again.id) }),
    ).rejects.toMatchObject({ code: 'SITE_GRANT_USED' });
    expect(siteContentHash(await site.readFiles(copy.id))).toBe(fresh.content_hash);
  });

  test('6. there is no way to delete', () => {
    const { raw, site } = setup();
    for (const o of [raw, site])
      for (const k of Object.keys(o)) expect(k.toLowerCase()).not.toMatch(/delete|remove|destroy|drop/);
  });
});
