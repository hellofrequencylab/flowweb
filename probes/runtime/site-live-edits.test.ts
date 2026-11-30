// Probe for FW-C-179 (edits made straight on the live site are caught and raised as one pull request
// where the client's version wins): `pnpm probe runtime/site-live-edits`. Tier 0.
// Surfaces: catchLiveEdits and LocalBareHost, exported by packages/daemon/src/index.ts; createFakeSite
// and guardSite, exported by packages/adapters/src/index.ts. Nothing here reaches a network.
// Proves:
//   1. When the live site matches the record, nothing is pushed or opened, and that is reported.
//   2. Edits on the live site (a changed client-owned file, a new file, a removed file) are raised as
//      one pull request against the record. Its branch holds the live version of every file; files
//      that were never part of the site (README) are untouched; the repository checkout is untouched.
//   3. The live site is only read: the platform sees no write, copy or publish.
//   4. The same edits are raised once: a second run opens nothing.
//   5. After the pull request merges, the live site matches the record again.
//   6. A further live edit while a pull request is open opens a new one and says so on the old one.
//   7. A live file with an unsafe path is left out and reported, and never lands in the repository.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { createFakeSite, guardSite } from '../../packages/adapters/src/index.ts';
import * as daemon from '../../packages/daemon/src/index.ts';

type Event = { type: string; site: string; detail: string; pr_url?: string };
type Result = {
  edits: { changed: string[]; added: string[]; removed: string[] };
  branch: string | null;
  pr: { number: number; url: string } | null;
  opened: boolean;
  skipped: string[];
};
const { LocalBareHost } = daemon;
const catchLiveEdits = (daemon as unknown as { catchLiveEdits?: (i: object) => Promise<Result> }).catchLiveEdits;

const enc = (s: string) => new TextEncoder().encode(s);
const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=probe', '-c', 'user.email=probe@localhost', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

const SITE = {
  'layout/theme.liquid': '<html>v1</html>',
  'templates/index.json': '{"order":["hero"]}',
  'snippets/old.liquid': 'old',
};

async function setup() {
  const tmp = mkdtempSync(join(tmpdir(), 'fw-probe-live-edits-'));
  const host = await LocalBareHost.init(join(tmp, 'remote.git'));
  const repo = join(tmp, 'work');
  mkdirSync(repo);
  g(repo, 'init', '--quiet', '-b', 'main');
  for (const [p, body] of Object.entries({ ...SITE, 'README.md': 'how we work\n' })) {
    mkdirSync(dirname(join(repo, p)), { recursive: true });
    writeFileSync(join(repo, p), body);
  }
  g(repo, 'add', '-A');
  g(repo, 'commit', '--quiet', '-m', 'the record');
  await host.pushBranch({ cwd: repo, branch: 'main' });

  const raw = createFakeSite({ files: SITE });
  const site = guardSite(raw, { ownedPaths: ['templates/*.json'] });
  const liveId = (await site.liveCopy()).id;
  const events: Event[] = [];
  const run = async () =>
    catchLiveEdits!({
      live: await site.readFiles(liveId),
      siteName: 'Corner Shop',
      repoDir: repo,
      base: 'main',
      host,
      onEvent: (e: Event) => events.push(e),
    });
  /** What the client does in the platform's own editor: it changes the live copy directly. */
  const clientEdits = (files: Record<string, string>) =>
    raw.writeFiles(liveId, new Map(Object.entries(files).map(([p, v]) => [p, enc(v)])));
  const show = (ref: string, path: string) => g(host.barePath, 'show', `${ref}:${path}`);
  return { host, repo, raw, events, run, clientEdits, show };
}

describe('catching live site edits (FW-C-179)', () => {
  test('the surface exists', () => {
    expect(typeof catchLiveEdits, 'MISSING: catchLiveEdits is not exported by the daemon').toBe('function');
  });

  test('1. a live site that matches the record raises nothing', async () => {
    const { host, events, run } = await setup();
    const r = await run();
    expect(r).toMatchObject({ branch: null, pr: null, opened: false });
    expect(await host.listPullRequests()).toEqual([]);
    expect(events.map((e) => e.type)).toEqual(['site.live_edit.none']);
  });

  test('2-5. live edits become one pull request where the live version wins, raised once', async () => {
    const { host, repo, raw, events, run, clientEdits, show } = await setup();
    await clientEdits({ 'templates/index.json': '{"order":["hero","sale"]}', 'sections/sale.liquid': 'sale' });
    const before = g(repo, 'status', '--porcelain') + g(repo, 'rev-parse', 'HEAD') + g(repo, 'branch', '--list');
    const callsBefore = raw.calls.length;

    const r = await run();
    expect(r.opened).toBe(true);
    expect(r.edits).toMatchObject({ changed: ['templates/index.json'], added: ['sections/sale.liquid'] });
    const prs = await host.listPullRequests();
    expect(prs).toHaveLength(1);
    expect(prs[0]).toMatchObject({ state: 'open', base: 'main', head: r.branch, number: r.pr!.number });
    expect(prs[0]!.title).toContain('Corner Shop');
    expect(show(r.branch!, 'templates/index.json')).toBe('{"order":["hero","sale"]}');
    expect(show(r.branch!, 'sections/sale.liquid')).toBe('sale');
    expect(show(r.branch!, 'layout/theme.liquid')).toBe('<html>v1</html>');
    expect(show(r.branch!, 'README.md')).toBe('how we work');
    expect(show('main', 'templates/index.json')).toBe('{"order":["hero"]}');
    expect(events.some((e) => e.type === 'site.live_edit.caught' && e.pr_url === r.pr!.url)).toBe(true);
    // 3. the live site was only read, and the checkout was left as it was
    expect(raw.calls.slice(callsBefore).map((c) => c.op)).toEqual(['read']);
    expect(g(repo, 'status', '--porcelain') + g(repo, 'rev-parse', 'HEAD') + g(repo, 'branch', '--list')).toBe(before);

    // 4. the same edits are raised once
    const again = await run();
    expect(again).toMatchObject({ opened: false, branch: r.branch, pr: { number: r.pr!.number } });
    expect(await host.listPullRequests()).toHaveLength(1);

    // 5. merged: the record now matches the live site
    await host.merge(r.pr!.number);
    expect(await run()).toMatchObject({ branch: null, pr: null, opened: false });
    expect(await host.listPullRequests()).toHaveLength(1);
  });

  test('6. a further live edit replaces the open pull request, and a removed file is removed', async () => {
    const { host, raw, run, clientEdits, show } = await setup();
    await clientEdits({ 'layout/theme.liquid': '<html>v2</html>' });
    const first = await run();
    await clientEdits({ 'layout/theme.liquid': '<html>v3</html>' });
    const second = await run();
    expect(second.opened).toBe(true);
    expect(second.pr!.number).not.toBe(first.pr!.number);
    expect(show(second.branch!, 'layout/theme.liquid')).toBe('<html>v3</html>');
    expect(host.comments(first.pr!.number).join('\n')).toContain(`#${second.pr!.number}`);

    // A site whose live copy no longer has snippets/old.liquid but still has that folder.
    const b = await setup();
    const live = new Map(Object.entries({ ...SITE, 'snippets/new.liquid': 'new' }).map(([p, v]) => [p, enc(v)]));
    live.delete('snippets/old.liquid');
    const r = await catchLiveEdits!({ live, siteName: 'Corner Shop', repoDir: b.repo, base: 'main', host: b.host });
    expect(r.edits).toEqual({ changed: [], added: ['snippets/new.liquid'], removed: ['snippets/old.liquid'] });
    expect(() => b.show(r.branch!, 'snippets/old.liquid')).toThrow();
    expect(b.show(r.branch!, 'README.md')).toBe('how we work');
    expect(raw.calls.some((c) => c.op === 'publish' || c.op === 'copy')).toBe(false);
  });

  test('7. a live file with an unsafe path is left out and reported', async () => {
    const { host, repo, events } = await setup();
    const live = new Map(Object.entries(SITE).map(([p, v]) => [p, enc(v)]));
    for (const p of ['../escape.txt', '.git/hooks/pre-commit', '/abs.txt']) live.set(p, enc('x'));
    const r = await catchLiveEdits!({
      live,
      siteName: 'Corner Shop',
      repoDir: repo,
      base: 'main',
      host,
      onEvent: (e: Event) => events.push(e),
    });
    expect(r.skipped).toEqual(['../escape.txt', '.git/hooks/pre-commit', '/abs.txt']);
    expect(r).toMatchObject({ branch: null, pr: null, opened: false });
    expect(events.map((e) => e.type)).toContain('site.live_edit.skipped');
    expect(await host.listPullRequests()).toEqual([]);
  });
});
