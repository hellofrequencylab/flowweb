// FW-C-198: the client page's read and writes on fwd, against a fake site behind the guard.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFakeSite, type FakeSite, guardSite } from '@fw/adapters';
import { openStore } from '@fw/eventlog';
import { connectSite } from '@fw/ledger';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createSiteHost, type SiteHost } from '../src/sites/site-host.ts';
import { IDS, REPO_ROOT, seed, tempHome, withWriter } from './api-fixtures.ts';

const home = tempHome();
const SITE = IDS.project;
const T0 = Date.parse('2026-12-01T10:00:00Z');
let fake: FakeSite;
let host: SiteHost;
let store: ReturnType<typeof openStore>;
const iso = (ms: number) => new Date(ms).toISOString();

beforeAll(() => {
  seed(home.path);
  withWriter(home.path, (w) =>
    connectSite(w, 'atlas', {
      platform: 'fake',
      site: 'atlas.example',
      credential: 'crd_atlasfake',
      owned_paths: ['config/settings_data.json'],
    }),
  );
  store = openStore({ path: join(home.path, 'db', 'fw.sqlite'), readonly: true });
  fake = createFakeSite({ files: { 'sections/hero.liquid': 'v0', 'config/settings_data.json': '{}' } });
  host = createSiteHost({
    home: home.path,
    repoRoot: REPO_ROOT,
    reader: store.reader(),
    now: () => new Date(T0),
    platformFor: () => fake,
  });
});
afterAll(() => {
  store.close();
  home.cleanup();
});

/** A preview copy and a stored proposal, as Propose leaves them. */
async function proposal(id: string, by = 'toni@acme.test') {
  const g = guardSite(fake);
  const copy = await g.createCopy(`Preview ${id}`);
  await g.writeFiles(copy.id, new Map([['sections/hero.liquid', new TextEncoder().encode(id)]]));
  const content_hash = await g.contentHash(copy.id);
  const dir = join(home.path, 'sites', SITE, 'proposals');
  mkdirSync(dir, { recursive: true });
  const p = {
    id,
    site_id: SITE,
    title: `Change ${id}`,
    note: '',
    proposer: { id: by, name: by, role: 'helper' },
    preview: { copy_id: copy.id, name: copy.name, preview_url: null, content_hash },
    pr: { url: `https://example.test/pr/${id}` },
    checks: [{ check: 'x', ok: true, detail: '' }],
    created_at: iso(T0),
  };
  writeFileSync(join(dir, `${id}.json`), JSON.stringify(p));
  return { copy_id: copy.id, content_hash };
}
const approval = (t: { copy_id: string; content_hash: string }, id: string, over = {}) => ({
  id,
  surface: 'flowweb.app',
  action: 'publish',
  site_id: SITE,
  ...t,
  approver: 'dan@acme.test',
  approver_role: 'admin',
  method: 'totp',
  step_up_at: iso(T0),
  approved_at: iso(T0),
  expires_at: iso(T0 + 30 * 60_000),
  ...over,
});

describe('site host', () => {
  test('a playground is made for a person and shows up in the site list', async () => {
    const pg = await host.playground(SITE, { owner: 'toni@acme.test', label: 'Toni' });
    const [site] = await host.list();
    expect(site).toMatchObject({ id: SITE, slug: 'atlas', platform: 'fake', error: null });
    expect(site!.playgrounds.map((p) => p.copy_id)).toEqual([pg.copy.id]);
  });

  test('only the owner of a playground can reset it', async () => {
    const pg = await host.playground(SITE, { owner: 'toni@acme.test' });
    await expect(host.reset(SITE, pg.copy.id, { by: 'byron@acme.test' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect((await host.reset(SITE, pg.copy.id, { by: 'toni@acme.test' })).playground.person_key).toBe(
      pg.person_key,
    );
  });

  test('comments are kept per proposal and a missing proposal is refused', async () => {
    await proposal('p1');
    host.comment(SITE, 'p1', { text: 'Looks good', by: 'dan@acme.test' });
    expect(() => host.comment(SITE, 'nope', { text: 'x', by: 'dan@acme.test' })).toThrow(/no proposal/);
    expect(() => host.comment(SITE, 'p1', { text: '', by: 'dan@acme.test' })).toThrow(/characters/);
    const p1 = (await host.list())[0]!.proposals.find((p) => p.id === 'p1')!;
    expect(p1.comments).toEqual([{ by: 'dan@acme.test', at: iso(T0), text: 'Looks good' }]);
    expect(p1.status).toBe('open');
  });

  test('an approved proposal publishes once; self-approval and no approval are refused', async () => {
    const t = await proposal('p2', 'dan@acme.test');
    await expect(host.publish(SITE, 'p2', {})).rejects.toThrow(/approval/);
    await expect(host.publish(SITE, 'p2', { approval: approval(t, 'a1') })).rejects.toMatchObject({
      code: 'RELEASE_SELF_APPROVAL',
    });
    const t3 = await proposal('p3');
    const rel = await host.publish(SITE, 'p3', { approval: approval(t3, 'a2') });
    expect((await fake.listCopies()).find((c) => c.role === 'live')!.id).toBe(t3.copy_id);
    await expect(host.publish(SITE, 'p3', { approval: approval(t3, 'a2') })).rejects.toBeTruthy();
    const site = (await host.list())[0]!;
    expect(site.live).toMatchObject({ copy_id: t3.copy_id });
    expect(site.proposals.find((p) => p.id === 'p3')!.status).toBe('published');
    expect(site.releases.at(-1)).toMatchObject({ id: rel.id, current: true });
  });

  test('a kept release can be put back with an approval for it', async () => {
    const [base] = (await host.list())[0]!.releases;
    const back = await host.restore(SITE, base!.id, {
      approval: approval(base!, 'a3', { action: 'undo' }),
    });
    expect(back.kind).toBe('undo');
    expect((await fake.listCopies()).find((c) => c.role === 'live')!.id).toBe(base!.copy_id);
  });
});
