import { createFakeSite, guardSite, type SitePlatform } from '@fw/adapters';
import { describe, expect, test } from 'vitest';
import {
  createPlaygrounds,
  parsePlaygroundName,
  playgroundKey,
  playgroundName,
} from '../src/sites/playground.ts';

const enc = (s: string) => new TextEncoder().encode(s);

describe('playground names', () => {
  test('a name round-trips, fits 50 characters and never carries the member id', () => {
    const person = { id: 'someone@example.com', label: 'A very long display name <b>!' };
    const name = playgroundName(person, 12);
    expect(name.length).toBeLessThanOrEqual(50);
    expect(name).not.toContain('example.com');
    expect(name).not.toMatch(/[<>!]/);
    expect(parsePlaygroundName(name)).toEqual({ person_key: playgroundKey(person.id), generation: 12 });
  });

  test('a name with no label still parses, and an ordinary copy is not a playground', () => {
    expect(parsePlaygroundName(playgroundName({ id: 'm1' }, 1))?.generation).toBe(1);
    expect(parsePlaygroundName('Summer sale [draft]')).toBeNull();
    expect(parsePlaygroundName('[pg-0123456789.1] renamed')).toBeNull();
  });
});

describe('createPlaygrounds', () => {
  test('reset with nothing changed writes nothing', async () => {
    const raw = createFakeSite({ files: { 'a.txt': 'a' } });
    const playgrounds = createPlaygrounds(guardSite(raw));
    await playgrounds.open({ id: 'm1' });
    const r = await playgrounds.reset({ id: 'm1' });
    expect(r).toMatchObject({ mode: 'in_place', restored: [] });
    expect(raw.calls.filter((c) => c.op === 'write')).toEqual([]);
  });

  test('the newest generation wins when a person has several copies', async () => {
    const site = guardSite(createFakeSite({ files: { 'a.txt': 'a' } }));
    const playgrounds = createPlaygrounds(site);
    await site.createCopy(playgroundName({ id: 'm1' }, 3));
    const older = await site.createCopy(playgroundName({ id: 'm1' }, 2));
    const pg = await playgrounds.open({ id: 'm1' });
    expect(pg.generation).toBe(3);
    expect(pg.copy.id).not.toBe(older.id);
    expect((await playgrounds.list()).length).toBe(1);
  });

  test('a reset the platform did not apply is refused and reported, not called done', async () => {
    const raw = createFakeSite({ files: { 'a.txt': 'a' } });
    const deaf: SitePlatform = { ...raw, writeFiles: async () => {} };
    const codes: (string | undefined)[] = [];
    const playgrounds = createPlaygrounds(guardSite(deaf), { onEvent: (e) => codes.push(e.code) });
    const pg = await playgrounds.open({ id: 'm1' });
    await raw.writeFiles(pg.copy.id, new Map([['a.txt', enc('changed')]]));
    await expect(playgrounds.reset({ id: 'm1' })).rejects.toMatchObject({
      code: 'PLAYGROUND_RESET_INCOMPLETE',
    });
    expect(codes).toContain('PLAYGROUND_RESET_INCOMPLETE');
  });

  test('a failed open does not block the next one', async () => {
    const raw = createFakeSite({ files: { 'a.txt': 'a' } });
    let fail = true;
    const flaky: SitePlatform = {
      ...raw,
      createCopy: async (name, from) => {
        if (fail) throw new Error('platform down');
        return raw.createCopy(name, from);
      },
    };
    const playgrounds = createPlaygrounds(guardSite(flaky));
    await expect(playgrounds.open({ id: 'm1' })).rejects.toThrow('platform down');
    fail = false;
    expect((await playgrounds.open({ id: 'm1' })).generation).toBe(1);
  });
});
