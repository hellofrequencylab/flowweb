// Probe for FW-C-292 (the Site watcher gets past the site's own bot check with a secret header):
// `pnpm probe flows/site-watch-pass`. Tier 0.
// Proves:
//   1. With crd_sitewatch on file, every page check sends x-flowweb-watch with its value, a site that
//      challenges everyone else answers 200, and the check records pass "sent".
//   2. The secret is in no file the watch writes (history, alerts).
//   3. Without the credential the check still runs, records pass "missing", and a challenged page says it was
//      stopped by the site's own bot check rather than looking like an outage.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { runWatch, watchDir } from '../../packages/daemon/src/flows/site-watch.ts';

const SECRET = 'probe-watch-pass-not-real-8c41';
const repoRoot = new URL('../..', import.meta.url).pathname;
const seen: (string | undefined)[] = [];
const site = createServer((req, res) => {
  const v = req.headers['x-flowweb-watch'];
  seen.push(typeof v === 'string' ? v : undefined);
  if (v === SECRET) res.writeHead(200).end('ok');
  else res.writeHead(429, { 'x-vercel-mitigated': 'challenge' }).end('challenge');
});
let base = '';

beforeAll(async () => {
  process.env.FW_VENDOR = 'fake';
  await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
});
afterAll(() => site.close());

function home(withCred: boolean): string {
  const h = realpathSync(mkdtempSync(join(tmpdir(), 'fw-watch-pass-')));
  if (withCred) {
    mkdirSync(join(h, 'creds'), { recursive: true, mode: 0o700 });
    writeFileSync(join(h, 'creds', 'crd_sitewatch'), SECRET, { mode: 0o600 });
  }
  return h;
}

const env = () => ({ ...process.env, FW_FREQUENCY_URL: base, FW_VERCEL_CLI_BIN: '/nonexistent/vercel' });

function written(dir: string): string {
  let all = '';
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    all += statSync(p).isDirectory() ? written(p) : readFileSync(p, 'utf8');
  }
  return all;
}

describe('FW-C-292', () => {
  test('the pass header gets the checks through, and the secret is not written anywhere', async () => {
    const h = home(true);
    seen.length = 0;
    const r = await runWatch({ repoRoot, fwHome: h, env: env() });
    expect(r.check?.pass).toBe('sent');
    expect(r.check?.pages.length).toBeGreaterThan(0);
    expect(r.check?.pages.every((p) => p.ok && p.status === 200)).toBe(true);
    expect(seen.length).toBe(r.check?.pages.length);
    expect(seen.every((v) => v === SECRET)).toBe(true);
    expect(written(watchDir(h))).not.toContain(SECRET);
  });

  test('without the credential the check says the bot check stopped it', async () => {
    const h = home(false);
    const r = await runWatch({ repoRoot, fwHome: h, env: env() });
    expect(r.check?.pass).toBe('missing');
    expect(r.check?.pages.every((p) => !p.ok && p.status === 429)).toBe(true);
    expect(r.check?.pages[0]?.error).toMatch(/bot check/);
  });
});
