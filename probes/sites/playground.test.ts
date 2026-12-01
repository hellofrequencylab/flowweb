// Probe for FW-C-177 (playgrounds: one private copy of the live site per person, reset to live,
// preview link): `pnpm probe sites/playground`. Tier 0.
// Surfaces: createPlaygrounds, PlaygroundError and parsePlaygroundName from
// packages/daemon/src/sites/playground.ts, over guardSite and createFakeSite from @fw/adapters.
// Proves:
//   1. Opening a playground gives a copy identical to the live site with a preview link; opening
//      again, even twice at once, returns the same copy and makes no second one.
//   2. Each person has their own copy. A write for one person lands only there: the other person's
//      copy and the live site do not change. The member id never appears in a copy's name.
//   3. Reset puts every changed file back to the live version on the same copy, client-owned files
//      included, and follows the live site when it has moved on since the copy was made.
//   4. A playground holding a file the live site lacks is reset by starting a new copy from live; the
//      old copy is still on the site afterwards. Nothing is deleted.
//   5. A playground that someone made live is no longer treated as a playground: the live site is
//      never written through this module, and the person gets a new copy.
//   6. Refusals throw and are reported as playground.refused events: no person, reset without a
//      playground, and a new playground past the site's copy limit (no copy is made).
//   7. The module offers no way to delete.
import { describe, expect, test } from 'vitest';
import { createFakeSite, guardSite } from '../../packages/adapters/src/index.ts';
import {
  createPlaygrounds,
  parsePlaygroundName,
  type PlaygroundEvent,
} from '../../packages/daemon/src/sites/playground.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b?: Uint8Array) => (b ? new TextDecoder().decode(b) : undefined);
const toni = { id: 'mem_toni_0001', label: 'Toni' };
const byron = { id: 'mem_byron_0002', label: 'Byron' };

function setup(maxCopies?: number) {
  const events: PlaygroundEvent[] = [];
  const raw = createFakeSite({
    files: {
      'layout/theme.liquid': '<html>',
      'sections/hero.liquid': 'hero v1',
      'templates/index.json': '{"order":["hero"]}',
    },
  });
  const site = guardSite(raw, { ownedPaths: ['templates/*.json'] });
  const playgrounds = createPlaygrounds(site, {
    onEvent: (e) => events.push(e),
    ...(maxCopies ? { maxCopies } : {}),
  });
  return { raw, site, playgrounds, events };
}

describe('site playgrounds (FW-C-177)', () => {
  test('1. a playground is a copy of the live site with a preview link, and there is only one', async () => {
    const { site, playgrounds, events } = setup();
    const live = await site.liveCopy();
    const pg = await playgrounds.open(toni);
    expect(pg.copy.role).toBe('copy');
    expect(pg.copy.id).not.toBe(live.id);
    expect(await site.contentHash(pg.copy.id)).toBe(await site.contentHash(live.id));
    expect(pg.preview_url).toMatch(/^https:\/\//);
    expect(pg.preview_url).toContain(pg.copy.id);
    expect((await playgrounds.changes(toni)).same).toBe(true);

    const [a, b] = await Promise.all([playgrounds.open(toni), playgrounds.open(toni)]);
    expect(a.copy.id).toBe(pg.copy.id);
    expect(b.copy.id).toBe(pg.copy.id);
    expect((await site.listCopies()).length).toBe(2);
    expect(events.filter((e) => e.type === 'playground.created').length).toBe(1);

    const [c, d] = await Promise.all([playgrounds.open(byron), playgrounds.open(byron)]);
    expect(c.copy.id).toBe(d.copy.id);
    expect((await site.listCopies()).length).toBe(3);
  });

  test('2. each person has their own copy, and a write stays inside it', async () => {
    const { site, playgrounds } = setup();
    const live = await site.liveCopy();
    const liveBefore = await site.contentHash(live.id);
    const t = await playgrounds.open(toni);
    const b = await playgrounds.open(byron);
    expect(t.copy.id).not.toBe(b.copy.id);
    expect((await playgrounds.list()).map((p) => p.copy.id).sort()).toEqual([t.copy.id, b.copy.id].sort());

    await playgrounds.write(toni, new Map([['sections/hero.liquid', enc('toni was here')]]));
    expect(dec((await site.readFiles(t.copy.id)).get('sections/hero.liquid'))).toBe('toni was here');
    expect(await site.contentHash(b.copy.id)).toBe(liveBefore);
    expect(await site.contentHash(live.id)).toBe(liveBefore);
    expect((await playgrounds.changes(toni)).changed).toEqual(['sections/hero.liquid']);
    expect((await playgrounds.changes(byron)).same).toBe(true);

    for (const c of await site.listCopies()) {
      expect(c.name).not.toContain(toni.id);
      expect(c.name).not.toContain(byron.id);
    }
    expect(parsePlaygroundName(t.copy.name)?.person_key).toBe(t.person_key);
    expect(t.person_key).not.toBe(b.person_key);
  });

  test('3. reset puts the same copy back to the live site, as live is now', async () => {
    const { raw, site, playgrounds, events } = setup();
    const pg = await playgrounds.open(toni);
    await playgrounds.write(toni, new Map([['sections/hero.liquid', enc('broken')]]));
    // The person rearranges a page in the platform's own editor (a client-owned file).
    await raw.writeFiles(pg.copy.id, new Map([['templates/index.json', enc('{"order":[]}')]]));
    expect((await playgrounds.changes(toni)).owned).toEqual(['templates/index.json']);
    // Meanwhile the live site moves on: a release goes live with a new file and a changed one.
    const release = await site.createCopy('release');
    await site.writeFiles(
      release.id,
      new Map([
        ['sections/hero.liquid', enc('hero v2')],
        ['sections/footer.liquid', enc('footer')],
      ]),
    );
    await raw.publish(release.id);
    const live = await site.liveCopy();
    expect(live.id).toBe(release.id);

    const copiesBefore = (await site.listCopies()).length;
    const r = await playgrounds.reset(toni);
    expect(r.mode).toBe('in_place');
    expect(r.playground.copy.id).toBe(pg.copy.id);
    expect(r.kept).toBeNull();
    expect(r.restored.sort()).toEqual([
      'sections/footer.liquid',
      'sections/hero.liquid',
      'templates/index.json',
    ]);
    expect(await site.contentHash(pg.copy.id)).toBe(await site.contentHash(live.id));
    expect(dec((await site.readFiles(pg.copy.id)).get('templates/index.json'))).toBe('{"order":["hero"]}');
    expect((await site.listCopies()).length).toBe(copiesBefore);
    expect(events.some((e) => e.type === 'playground.reset' && e.copy_id === pg.copy.id)).toBe(true);
  });

  test('4. a reset that would need a delete starts a new copy and keeps the old one', async () => {
    const { site, playgrounds } = setup();
    const live = await site.liveCopy();
    const old = await playgrounds.open(toni);
    await playgrounds.write(toni, new Map([['sections/extra.liquid', enc('new section')]]));
    expect((await playgrounds.changes(toni)).added).toEqual(['sections/extra.liquid']);

    const r = await playgrounds.reset(toni);
    expect(r.mode).toBe('fresh_copy');
    expect(r.playground.copy.id).not.toBe(old.copy.id);
    expect(r.playground.generation).toBe(old.generation + 1);
    expect(r.kept?.id).toBe(old.copy.id);
    expect(await site.contentHash(r.playground.copy.id)).toBe(await site.contentHash(live.id));
    expect((await playgrounds.find(toni))?.copy.id).toBe(r.playground.copy.id);
    expect((await playgrounds.list()).length).toBe(1);

    const kept = await site.readFiles(old.copy.id);
    expect(dec(kept.get('sections/extra.liquid'))).toBe('new section');
    expect((await site.listCopies()).some((c) => c.id === old.copy.id)).toBe(true);
  });

  test('5. a playground that was made live is left alone', async () => {
    const { raw, site, playgrounds } = setup();
    const pg = await playgrounds.open(toni);
    await raw.publish(pg.copy.id); // someone made it live on the platform itself
    const liveHash = await site.contentHash(pg.copy.id);
    expect(await playgrounds.find(toni)).toBeNull();
    await expect(
      playgrounds.write(toni, new Map([['sections/hero.liquid', enc('x')]])),
    ).rejects.toMatchObject({ code: 'PLAYGROUND_NONE' });
    await expect(playgrounds.reset(toni)).rejects.toMatchObject({ code: 'PLAYGROUND_NONE' });

    const next = await playgrounds.open(toni);
    expect(next.copy.id).not.toBe(pg.copy.id);
    expect(next.generation).toBe(pg.generation + 1);
    await playgrounds.write(toni, new Map([['sections/hero.liquid', enc('y')]]));
    expect(await site.contentHash(pg.copy.id)).toBe(liveHash);
    expect(raw.calls.filter((c) => c.op === 'write' && c.copy_id === pg.copy.id)).toEqual([]);
  });

  test('6. refusals throw and are reported', async () => {
    const { site, playgrounds, events } = setup(2);
    await expect(playgrounds.open({ id: '' })).rejects.toMatchObject({ code: 'PLAYGROUND_BAD_PERSON' });
    await expect(playgrounds.reset(byron)).rejects.toMatchObject({ code: 'PLAYGROUND_NONE' });
    await playgrounds.open(toni); // live + one playground = the limit of 2
    await expect(playgrounds.open(byron)).rejects.toMatchObject({ code: 'PLAYGROUND_LIMIT' });
    expect((await site.listCopies()).length).toBe(2);
    const refused = events.filter((e) => e.type === 'playground.refused').map((e) => e.code);
    expect(refused).toEqual(['PLAYGROUND_BAD_PERSON', 'PLAYGROUND_NONE', 'PLAYGROUND_LIMIT']);
  });

  test('7. there is no way to delete', () => {
    const { playgrounds } = setup();
    for (const k of Object.keys(playgrounds)) expect(k.toLowerCase()).not.toMatch(/delete|remove|destroy|drop/);
  });
});
