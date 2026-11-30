// Probe for FW-C-174 (Shopify as a site platform, through the Shopify CLI): `pnpm probe adapters/shopify-site`.
// Tier 0.
// Surfaces: createShopifySite, SHOPIFY_THEME_TOKEN_ENV, runSiteConformance and guardSite exported by
// packages/adapters/src/index.ts, run against probes/adapters/_shopify-cli-stub.mjs as the `shopify`
// binary (a stand-in for the real CLI's theme commands, holding a fake store in a temp directory).
// Proves:
//   1. The adapter passes the site conformance suite against the stub store.
//   2. The live theme is never pushed to, even without the guard: the adapter itself refuses, and the
//      stub never sees a push naming the live theme.
//   3. No call ever carries --live, --allow-live, --password or a delete command; every push carries
//      --nodelete and a theme id; the store is named on every call.
//   4. The Theme Access password arrives only in the environment variable, never in argv, and never
//      in an error message; the CLI sees no other variable from the parent beyond the allowlist.
//   5. Preview links name the theme, and the guarded site works end to end (copy, write, publish).
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  createShopifySite,
  guardSite,
  runSiteConformance,
  SHOPIFY_THEME_TOKEN_ENV,
} from '../../packages/adapters/src/index.ts';

const STORE = 'probe-store.myshopify.com';
const PASSWORD = 'shptka_probe0000000000000000000000';
const b64 = (s: string) => Buffer.from(s).toString('base64');

function stubStore() {
  const dir = mkdtempSync(join(tmpdir(), 'fw-shopify-stub-'));
  writeFileSync(join(dir, 'token'), PASSWORD);
  writeFileSync(
    join(dir, 'state.json'),
    JSON.stringify({
      themes: [
        { id: 101, name: 'Live theme', role: 'live', files: { 'layout/theme.liquid': b64('<html>') } },
        { id: 102, name: 'Old draft', role: 'unpublished', files: {} },
      ],
    }),
  );
  const bin = join(dir, 'shopify');
  const stub = join(import.meta.dirname, '_shopify-cli-stub.mjs');
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${stub}" "${dir}" "$@"\n`);
  chmodSync(bin, 0o755);
  const calls = () =>
    readFileSync(join(dir, 'calls.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { argv: string[]; token_in_env: boolean; env_keys: string[] });
  const state = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  return { bin, calls, state };
}

describe('Shopify site platform (FW-C-174)', () => {
  test('1. passes the site conformance suite', async () => {
    const s = stubStore();
    const results = await runSiteConformance(createShopifySite({ store: STORE, password: PASSWORD, bin: s.bin }));
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results.length).toBeGreaterThanOrEqual(4);
  });

  test('2. the live theme is never pushed, even without the guard', async () => {
    const s = stubStore();
    const site = createShopifySite({ store: STORE, password: PASSWORD, bin: s.bin });
    await expect(
      site.writeFiles('101', new Map([['layout/theme.liquid', Buffer.from('broken')]])),
    ).rejects.toMatchObject({ code: 'SITE_LIVE_WRITE' });
    expect(s.calls().some((c) => c.argv[1] === 'push')).toBe(false);
    expect(s.state().themes[0].files['layout/theme.liquid']).toBe(b64('<html>'));
  });

  test('3. no forbidden argument ever reaches the CLI', async () => {
    const s = stubStore();
    await runSiteConformance(createShopifySite({ store: STORE, password: PASSWORD, bin: s.bin }));
    const calls = s.calls();
    expect(calls.length).toBeGreaterThan(5);
    for (const { argv } of calls) {
      for (const bad of ['--live', '-l', '--allow-live', '-a', '--password', 'delete']) expect(argv).not.toContain(bad);
      expect(argv[argv.indexOf('--store') + 1]).toBe(STORE);
      if (argv[1] === 'push') {
        expect(argv).toContain('--nodelete');
        expect(argv[argv.indexOf('--theme') + 1]).toMatch(/^\d+$/);
      }
    }
    expect(s.state().deleted).toBeUndefined();
  });

  test('4. the password travels only in the environment', async () => {
    const s = stubStore();
    process.env.FW_PROBE_PARENT_SECRET = 'parent-only';
    await createShopifySite({ store: STORE, password: PASSWORD, bin: s.bin }).listCopies();
    delete process.env.FW_PROBE_PARENT_SECRET;
    const [call] = s.calls();
    expect(call!.token_in_env).toBe(true);
    expect(call!.env_keys).toContain(SHOPIFY_THEME_TOKEN_ENV);
    expect(call!.env_keys).not.toContain('FW_PROBE_PARENT_SECRET');
    expect(JSON.stringify(call!.argv)).not.toContain(PASSWORD);

    const wrong = createShopifySite({ store: STORE, password: `${PASSWORD}x`, bin: s.bin });
    const err = await wrong.listCopies().catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain(PASSWORD);
  });

  test('5. preview links name the theme and the guarded site works end to end', async () => {
    const s = stubStore();
    const site = guardSite(createShopifySite({ store: STORE, password: PASSWORD, bin: s.bin }));
    const copies = await site.listCopies();
    expect(copies.find((c) => c.id === '102')?.preview_url).toBe(`https://${STORE}/?preview_theme_id=102`);
    const copy = await site.createCopy('Playground');
    await site.writeFiles(copy.id, new Map([['sections/new.liquid', Buffer.from('new')]]));
    const hash = await site.contentHash(copy.id);
    await site.publish(copy.id, {
      grant_id: 'g1',
      copy_id: copy.id,
      content_hash: hash,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    expect((await site.liveCopy()).id).toBe(copy.id);
    expect(s.state().themes.find((t: { id: number }) => t.id === 101).role).toBe('unpublished');
  });
});
