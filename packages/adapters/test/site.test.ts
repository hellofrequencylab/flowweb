import { describe, expect, test } from 'vitest';
import { createFakeSite, globToRegExp, guardSite, type SitePlatform, siteContentHash } from '../src/index.ts';

const enc = (s: string) => new TextEncoder().encode(s);

describe('globToRegExp', () => {
  test('* stays inside a folder, ** crosses folders', () => {
    expect(globToRegExp('templates/*.json').test('templates/index.json')).toBe(true);
    expect(globToRegExp('templates/*.json').test('templates/customers/login.json')).toBe(false);
    expect(globToRegExp('templates/**/*.json').test('templates/customers/login.json')).toBe(true);
    expect(globToRegExp('templates/**/*.json').test('templates/index.json')).toBe(true);
    expect(globToRegExp('config/settings_data.json').test('config/settings_dataXjson')).toBe(false);
  });
});

describe('siteContentHash', () => {
  test('ignores insertion order and changes with any byte', () => {
    const a = new Map([
      ['a', enc('1')],
      ['b', enc('2')],
    ]);
    const b = new Map([
      ['b', enc('2')],
      ['a', enc('1')],
    ]);
    expect(siteContentHash(a)).toBe(siteContentHash(b));
    expect(siteContentHash(a)).not.toBe(siteContentHash(new Map([...a, ['b', enc('3')]])));
  });
});

describe('guardSite', () => {
  test('an owned file the live site does not have is dropped, not invented', async () => {
    const site = guardSite(createFakeSite({ files: { 'x.liquid': 'x' } }), {
      ownedPaths: ['templates/*.json'],
    });
    const copy = await site.createCopy('c');
    await site.writeFiles(copy.id, new Map([['templates/new.json', enc('{}')]]), { carryOwned: true });
    expect((await site.readFiles(copy.id)).has('templates/new.json')).toBe(false);
  });

  test('a platform showing no live copy is refused rather than guessed', async () => {
    const raw = createFakeSite();
    const broken: SitePlatform = {
      ...raw,
      listCopies: async () => (await raw.listCopies()).map((c) => ({ ...c, role: 'copy' as const })),
    };
    await expect(guardSite(broken).createCopy('c')).rejects.toMatchObject({ code: 'SITE_NO_LIVE' });
  });

  test('a write that is all owned files with nothing to carry sends nothing', async () => {
    const raw = createFakeSite();
    const site = guardSite(raw, { ownedPaths: ['*.json'] });
    const copy = await site.createCopy('c');
    await site.writeFiles(copy.id, new Map([['a.json', enc('{}')]]), { carryOwned: true });
    expect(raw.calls.filter((c) => c.op === 'write')).toEqual([]);
  });
});
