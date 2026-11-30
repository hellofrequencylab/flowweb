import { describe, expect, test } from 'vitest';
import { type CliResult, createShopifySite, type ShopifyExec } from '../src/index.ts';

const STORE = 'unit-store.myshopify.com';
const ok = (stdout = ''): CliResult => ({ status: 0, stdout, stderr: '' });

function recording(answer: (argv: string[]) => CliResult) {
  const seen: string[][] = [];
  const exec: ShopifyExec = (argv) => {
    seen.push(argv);
    return answer(argv);
  };
  return { seen, exec };
}

describe('createShopifySite', () => {
  test('refuses a store that is not a myshopify address, and an empty password', () => {
    expect(() => createShopifySite({ store: 'example.com', password: 'x' })).toThrow(/myshopify/);
    expect(() => createShopifySite({ store: STORE, password: '' })).toThrow(/password/);
  });

  test('reads the theme list past a banner, and treats a main role as live', async () => {
    const { exec } = recording(() =>
      ok(
        'Welcome to Shopify CLI\n[{"id":1,"name":"A","role":"main"},{"id":2,"name":"B","role":"development"}]',
      ),
    );
    const copies = await createShopifySite({ store: STORE, password: 'p', exec }).listCopies();
    expect(copies.map((c) => [c.id, c.role])).toEqual([
      ['1', 'live'],
      ['2', 'copy'],
    ]);
  });

  test('a failure names the command and never repeats the password', async () => {
    const { exec } = recording(() => ({ status: 1, stdout: '', stderr: 'bad password secretpw' }));
    const err = await createShopifySite({ store: STORE, password: 'secretpw', exec })
      .listCopies()
      .catch((e: Error) => e);
    expect((err as Error).message).toMatch(/shopify theme list failed/);
    expect((err as Error).message).not.toContain('secretpw');
  });

  test('a theme name that looks like a forbidden flag is refused before the CLI runs', async () => {
    const { seen, exec } = recording(() => ok('{"theme":{"id":9}}'));
    const site = createShopifySite({ store: STORE, password: 'p', exec });
    await expect(site.createCopy('--live', '1')).rejects.toThrow(/refused/);
    expect(seen).toEqual([]);
  });

  test('a duplicate that does not report an id is an error, not a guess', async () => {
    const { exec } = recording(() => ok('{}'));
    await expect(
      createShopifySite({ store: STORE, password: 'p', exec }).createCopy('x', '1'),
    ).rejects.toThrow(/did not say the new id/);
  });
});
