// Probe security/aikido-sites (FW-C-263). Aikido AI code audit, 2026-12-28, client site findings.
// Surfaces: guardSite and createFakeSite (packages/adapters), proposeSiteChange (packages/daemon),
// playgroundName (packages/daemon/src/sites/playground.ts), checkChange
// (packages/daemon/src/flows/site-build.ts) and ownPlaygroundsOnly (hosted/server/sites.mjs).
// Acceptance:
//   - 1579651692: content written while a copy is being published never stays live under the grant;
//     the previous live copy is put back and the publish is refused, and a write through the guard
//     during a publish is refused
//   - 1579651745: a proposer cannot propose another person's playground
//   - 1579651764: a built fix that changes a file the approved proposal does not name is not sent
//   - 1579651683: the hosted /sites answer carries only the viewer's own playground
import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { createFakeSite, guardSite, siteContentHash } from '../../packages/adapters/src/index.ts';
import { proposeSiteChange } from '../../packages/daemon/src/index.ts';
import { checkChange } from '../../packages/daemon/src/flows/site-build.ts';
import { playgroundName } from '../../packages/daemon/src/sites/playground.ts';
import { ownPlaygroundsOnly } from '../../hosted/server/sites.mjs';

const enc = (s: string) => new TextEncoder().encode(s);
const LIVE = { 'index.html': '<h1>live</h1>' };
const liveOf = async (raw: ReturnType<typeof createFakeSite>) => (await raw.listCopies()).find((c) => c.role === 'live')!;
const later = () => new Date(Date.now() + 3_600_000).toISOString();

describe('security/aikido-sites', () => {
  test('1579651692: what goes live is what was approved', async () => {
    const raw = createFakeSite({ files: LIVE });
    const live = await liveOf(raw);
    const copy = await raw.createCopy('preview', live.id);
    await raw.writeFiles(copy.id, new Map([['index.html', enc('<h1>approved</h1>')]]));
    const approved = siteContentHash(await raw.readFiles(copy.id));
    let site: ReturnType<typeof guardSite>;
    let busy: unknown = null;
    // A platform that takes one more write between the guard's check and the copy going live.
    const racing = {
      name: raw.name,
      listCopies: () => raw.listCopies(),
      readFiles: (id: string) => raw.readFiles(id),
      writeFiles: (id: string, f: Map<string, Uint8Array>) => raw.writeFiles(id, f),
      createCopy: (n: string, from: string) => raw.createCopy(n, from),
      publish: async (id: string) => {
        if (id === copy.id) {
          busy = await site.writeFiles(copy.id, new Map([['x.html', enc('x')]])).then(
            () => null,
            (e: { code?: string }) => e.code,
          );
          await raw.writeFiles(copy.id, new Map([['index.html', enc('<h1>swapped</h1>')]]));
        }
        return raw.publish(id);
      },
    };
    site = guardSite(racing as typeof raw);
    const grant = { grant_id: 'g1', copy_id: copy.id, content_hash: approved, expires_at: later() };
    await expect(site.publish(copy.id, grant)).rejects.toMatchObject({ code: 'SITE_GRANT_STALE' });
    expect(busy, 'a write through the guard during the publish is refused').toBe('SITE_BUSY');
    expect((await liveOf(raw)).id, 'the previous live copy is back').toBe(live.id);
  });

  test('1579651745: only your own playground can be proposed', async () => {
    const raw = createFakeSite({ files: LIVE });
    const site = guardSite(raw);
    const theirs = await raw.createCopy(playgroundName({ id: 'sam@example.com' }, 1), (await liveOf(raw)).id);
    await raw.writeFiles(theirs.id, new Map([['index.html', enc('<h1>private draft</h1>')]]));
    await expect(
      proposeSiteChange({
        site,
        site_id: 'acme',
        playground_copy_id: theirs.id,
        proposer: { id: 'toni@example.com', name: 'Toni', role: 'helper' },
        title: 'Not mine',
        repo: { cwd: '/nonexistent', host: {} as never },
        fwHome: '/nonexistent',
      } as never),
    ).rejects.toMatchObject({ code: 'PROPOSE_NOT_YOURS' });
  });

  test('1579651764: a fix stays inside the files its proposal names', () => {
    const problems = checkChange(['sections/hero.liquid', 'layout/theme.liquid'], '', 4, ['sections/hero.liquid']);
    expect(problems.join(' ')).toMatch(/layout\/theme\.liquid/);
    expect(checkChange(['sections/hero.liquid'], '', 4, ['sections/hero.liquid'])).toEqual([]);
  });

  test('1579651683: the hosted site list shows only the viewer their own playground', () => {
    const sha = (t: string) => createHash('sha256').update(t).digest('hex');
    const key = (e: string) => sha(e).slice(0, 10);
    const body = {
      data: [
        {
          id: 'acme',
          playgrounds: [
            { copy_id: 'c1', person_key: key('toni@example.com'), preview_url: 'https://p/1' },
            { copy_id: 'c2', person_key: key('sam@example.com'), preview_url: 'https://p/2' },
          ],
        },
      ],
    };
    const out = ownPlaygroundsOnly(body, ' Toni@Example.com ', sha);
    expect(out.data[0].playgrounds.map((p: { copy_id: string }) => p.copy_id)).toEqual(['c1']);
    expect(ownPlaygroundsOnly(body, '', sha).data[0].playgrounds).toEqual([]);
  });
});
