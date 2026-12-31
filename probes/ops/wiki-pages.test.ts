// Probe for FW-C-293 (a local wiki writer's progress, pause and pages to approve): `pnpm probe ops/wiki-pages`.
// Tier 0. Surfaces: packages/daemon/src/wiki/pages.ts and a real fwd with pairing on for /v1/flows/wiki-pages.
//
// Proves: no config file means nothing is read or written; a page is shown only when its checksum fits its text and
// nothing in it is unseen; links, folders, big files and strange words in out/ never come through; the pause file
// follows the Owner's pause and FlowWeb's own stops, and an unreadable stop is a pause; the CLI token can neither
// pause nor answer; a yes needs the seal of everything on screen, a page that is not held, and a FlowWeb that is not stopped;
// the answer file carries that seal and the event the browser session; a yes
// keeps the page as it was read where its writer cannot, and a later no to that text takes it away.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type Daemon, startDaemon } from '../../packages/daemon/src/daemon.ts';
import { pageOf, readPage, statusOf, syncPause, wikiView } from '../../packages/daemon/src/wiki/pages.ts';
import { call, tempHome } from '../../packages/daemon/test/api-fixtures.ts';

const home = tempHome();
const folder = join(home.path, 'wiki');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const page = (id: string, over: Record<string, unknown> = {}) => {
  const body = String(over.body ?? `# ${id}\n\n- Boil the water for 1 minute. [1]\n`);
  return {
    v: 1, id, title: `Page ${id}`, section: 'Water', safety: true, state: 'ready', problems: [], score: 80, round: 1,
    made: '2026-12-30T00:00:00Z', body, checksum: sha(body),
    sources: [{ n: 1, url: 'https://www.example.gov/water', title: 'Water', publisher: 'Water Office', licence: 'Public domain', official: true, fetched: '2026-12-30T10:00:00.000Z' }, { n: 2, url: 'javascript:alert(1)', title: 'x' }],
    checks: { sentences: 1, one_source: 0, clashes: 0, traps: { sent: 5, caught: 5 } },
    ...over,
  };
};
const sealOf = (id: string, p: unknown = page(id)) => pageOf(id, p)?.seal;
const drop = (id: string, body: unknown = page(id)) =>
  writeFileSync(join(folder, 'out/drafts', `${id}.json`), typeof body === 'string' ? body : JSON.stringify(body));
const control = (name: string) => {
  const p = join(folder, 'control', name);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
};
const running = () => false;

let d: Daemon;
let browser: Record<string, string> = {};
let cli: Record<string, string> = {};
const BASE = '/v1/flows/wiki-pages';
const post = (path: string, body: unknown, headers = browser) => call(d.port, 'POST', `${BASE}${path}`, { body, headers });

beforeAll(async () => {
  process.env.FW_WIKI_PAGES_MS = '100';
  d = await startDaemon({ fwHome: home.path, port: 0, log: () => {} });
  const paired = await call(d.port, 'POST', '/v1/pair', { body: { code: d.pairingCode, device_label: 'probe' } });
  browser = { cookie: String(paired.headers['set-cookie']).split(';')[0] ?? '' };
  cli = { authorization: `Bearer ${readFileSync(join(home.path, 'pairing', 'cli.token'), 'utf8').trim()}` };
});
afterAll(async () => {
  delete process.env.FW_WIKI_PAGES_MS;
  await d?.stop('probe done');
  home.cleanup();
});

test('off until the config file exists', async () => {
  for (const p of ['out/drafts', 'out/status', 'control/pause', 'control/decisions', 'control/approved']) mkdirSync(join(folder, p), { recursive: true });
  drop('water');
  writeFileSync(
    join(folder, 'out/status/status.json'),
    JSON.stringify({ v: 1, at: '2026-12-30T00:00:00Z', state: 'waiting', why: 'too_warm', counts: { pages: 9 } }),
  );
  expect(wikiView(home.path, running)).toEqual({ key: 'wiki-pages', configured: false });
  expect(syncPause({ fwHome: home.path, stopped: running })).toBeNull();
  expect(control('pause/state.json')).toBeNull();
  expect((await post('/pages/water/answer', { answer: 'yes', seal: sealOf('water') })).status).toBe(404);
  mkdirSync(join(home.path, 'wiki-pages'), { recursive: true });
  writeFileSync(join(home.path, 'wiki-pages/config.json'), JSON.stringify({ folder }));
});

test('only an honest page in its exact shape is shown', () => {
  expect(pageOf('water', page('water'))).toMatchObject({ id: 'water', state: 'ready', safety: true });
  expect(pageOf('water', page('water'))?.sources.map((s) => s.url)).toEqual(['https://www.example.gov/water', '']);
  expect(pageOf('water', page('other'))).toBeNull();
  expect(pageOf('water', page('water', { checksum: sha('something else') }))).toBeNull();
  for (const hidden of ['\u202e', '\u200b', '\u0007', '\r', '\t', '\u00ad', '\u3164', '\u{e0041}', '\u{e0100}', '\u{e01ef}', '\u034f', '\ud800']) {
    expect(pageOf('water', page('water', { body: `Boil${hidden} it` }))).toBeNull();
    expect(pageOf('water', page('water', { title: `Boil${hidden} it` }))).toBeNull();
    expect(pageOf('water', page('water', { section: `Wa${hidden}ter` }))).toBeNull();
    for (const word of ['title', 'publisher', 'licence'])
      expect(pageOf('water', page('water', { sources: [{ [word]: `C${hidden}DC` }] }))).toBeNull();
  }
  expect(pageOf('water', page('water', { safety: undefined }))?.safety).toBe(true);
  // a problem this version has no word for still holds the page
  expect(pageOf('water', page('water', { problems: ['<b>new</b>'] }))).toMatchObject({ state: 'held', problems: [] });
  expect(statusOf({ v: 1, at: '2026-12-30T00:00:00Z', state: 'waiting', why: 'click here', now: 'a\nb', counts: { pages: -1 } })).toMatchObject({
    why: '', now: 'a b', counts: { pages: 0 },
  });
  expect(statusOf({ v: 1, at: 'soon', state: 'working' })).toBeNull();
});

test('odd shapes neither break the page nor pass for something else', () => {
  const odd = JSON.parse('{"toString":1,"valueOf":2}');
  expect(pageOf('water', page('water', { problems: [odd], notes: [odd], title: odd, section: odd, sources: [odd, null], checks: odd }))).toMatchObject({
    state: 'held', problems: [], notes: ['other'], title: 'water',
  });
  expect(pageOf('water', page('water', { problems: odd }))?.state).toBe('held');
  expect(pageOf('water', page('water', { notes: ['official_unread', 'brand_new'] }))?.notes).toEqual(['official_unread', 'other']);
  expect(statusOf({ v: 1, at: '2026-12-30T00:00:00Z', state: odd })).toBeNull();
  expect(statusOf({ v: 1, at: '2026-12-30T00:00:00Z', state: 'waiting', why: odd, now: odd, counts: odd })).toMatchObject({ why: '', now: '' });
  const bad = [
    'https://[/x', 'https://[::1]/x', 'https://127.0.0.1/', 'https://2130706433/', 'https://0x7f.1/', 'https://me:pw@example.org/', 'https://example.org:8443/',
    'http://example.org/', 'https://router.lan/', 'https://nas.local/', 'https://localhost/', 'https://box.tail1.ts.net/', 'data:text/html,x', odd,
  ];
  const got = pageOf('water', page('water', { sources: [...bad, 'https://www.example.org/a?b=1'].map((url, n) => ({ n, url, title: 'x' })) }));
  expect(got?.sources.map((s) => s.url)).toEqual([...bad.map(() => ''), 'https://www.example.org/a?b=1']);
});

test('a document on this machine and a refused address are not mixed up', () => {
  const urls = ['shelf:manual.txt', 'javascript:alert(1)', 'https://router.lan/', '', undefined, 'https://www.example.org/a'];
  const got = pageOf('water', page('water', { sources: urls.map((url, n) => ({ n, url, title: 'x', kind: 'shelf' })) }));
  expect(got?.sources.map((s) => s.kind)).toEqual(['shelf', 'refused', 'refused', 'refused', 'refused', 'web']);
  expect(got?.sources.map((s) => s.url)).toEqual(['', '', '', '', '', 'https://www.example.org/a']);
});

test('sources that do not fit are counted, not just dropped', () => {
  const sources = Array.from({ length: 63 }, (_, n) => ({ n, title: 'x' }));
  expect(pageOf('water', page('water', { sources }))).toMatchObject({ sources_cut: 3 });
  expect(pageOf('water', page('water'))).toMatchObject({ sources_cut: 0 });
});

test('many pages are read once, and a changed one again', () => {
  const many = join(home.path, 'many');
  mkdirSync(join(many, 'out/drafts'), { recursive: true });
  const text = `Boil the water. ${'word '.repeat(4_000)}`;
  for (let i = 0; i < 300; i++) writeFileSync(join(many, 'out/drafts', `p${i}.json`), JSON.stringify(page(`p${i}`, { body: text })));
  mkdirSync(join(home.path, 'two/wiki-pages'), { recursive: true });
  writeFileSync(join(home.path, 'two/wiki-pages/config.json'), JSON.stringify({ folder: many }));
  const look = () => {
    const from = performance.now();
    const v = wikiView(join(home.path, 'two'), running) as any;
    return { ms: performance.now() - from, v };
  };
  const first = look();
  const second = look();
  expect(second.v.pages).toHaveLength(300);
  expect(second.ms).toBeLessThan(first.ms / 2); // a ratio, so a busy machine does not fail it
  writeFileSync(join(many, 'out/drafts/p7.json'), JSON.stringify(page('p7', { body: text.replace('Boil', 'Heat') })));
  const was = (r: typeof first) => r.v.pages.find((p: { id: string }) => p.id === 'p7').seal;
  expect(was(look())).not.toBe(was(second));
}, 60_000);

test('links, folders, big files and other names never come through', () => {
  writeFileSync(join(home.path, 'secret.json'), JSON.stringify(page('linked')));
  symlinkSync(join(home.path, 'secret.json'), join(folder, 'out/drafts/linked.json'));
  mkdirSync(join(folder, 'out/drafts/folder.json'));
  drop('big', JSON.stringify({ ...page('big'), pad: 'x'.repeat(600_000) }));
  drop('broken', '{');
  const v = wikiView(home.path, running) as any;
  expect(v.pages.map((p: { id: string }) => p.id)).toEqual(['water']);
  expect(v.unreadable).toBe(4);
  expect(v.status).toMatchObject({ why: 'too_warm', counts: { pages: 9 } });
  for (const id of ['../../secret', '..', 'a/b', 'Water', '']) expect(readPage(folder, id)).toBeNull();
  for (const n of ['linked', 'folder', 'big', 'broken']) rmSync(join(folder, 'out/drafts', `${n}.json`), { recursive: true });
});

test('the pause file follows the Owner and FlowWeb\'s own stops', async () => {
  await expect.poll(() => control('pause/state.json')).toEqual({ v: 1, paused: false });
  expect((statSync(join(folder, 'control/pause/state.json')).mode & 0o777) & 0o007).toBe(0);
  expect((await post('/pause', { paused: true }, cli)).status).toBe(403);
  expect((await post('/pause', { paused: 'yes' })).status).toBe(400);
  expect((await post('/pause', { paused: true })).status).toBe(200);
  expect(control('pause/state.json')).toEqual({ v: 1, paused: true });
  expect((await post('/pause', { paused: false })).status).toBe(200);
  expect(control('pause/state.json')).toEqual({ v: 1, paused: false });
  const broken = () => {
    throw new Error('unreadable');
  };
  expect(syncPause({ fwHome: home.path, stopped: broken })).toBe(true);
  expect(syncPause({ fwHome: home.path, stopped: running })).toBe(false);
});

test('a yes is for the text on screen, from a paired browser', async () => {
  const { checksum } = page('water');
  const seal = sealOf('water');
  expect((await post('/pages/water/answer', { answer: 'yes', seal }, cli)).status).toBe(403);
  expect((await post('/pages/water/answer', { answer: 'sure', seal })).status).toBe(400);
  expect((await post('/pages/water/answer', { answer: 'yes', seal: checksum })).status).toBe(409);
  // the same body, but another title, source, note or safety mark than the Owner saw
  const other = [{ title: 'Drink it raw' }, { sources: [] }, { sources: [{ ...page('water').sources[0], licence: 'Other' }, page('water').sources[1]] }, { notes: ['official_unread'] }, { safety: false }, { section: 'x' }];
  for (const over of other) {
    drop('water', page('water', over));
    expect((await post('/pages/water/answer', { answer: 'yes', seal })).status).toBe(409);
  }
  drop('water', page('water', { made_from: 'never shown' }));
  expect(control('decisions/water.json')).toBeNull();
  expect((await post('/pages/water/answer', { answer: 'yes', seal })).status).toBe(200);
  expect(control('decisions/water.json')).toMatchObject({ v: 1, id: 'water', answer: 'yes', checksum });
  const kept = control('approved/water.json');
  expect(kept).toMatchObject({ v: 1, id: 'water', body: page('water').body, checksum, checks: { traps: { sent: 5, caught: 5 } } });
  expect(kept.approved).toEqual({ at: new Date().toISOString().slice(0, 10), checksum, seal });
  expect(kept.made_from).toBeUndefined(); // only what was shown
  // what the wiki reads from it
  for (const field of 'v id state title section safety made body checksum sources notes approved'.split(' ')) expect(kept).toHaveProperty(field);
  expect(kept.sources[0]).toEqual({
    n: 1, kind: 'web', url: 'https://www.example.gov/water', title: 'Water', publisher: 'Water Office', licence: 'Public domain', official: true, fetched: '2026-12-30T10:00:00.000Z',
  });
  const ev = d.writer.get<{ payload: string; actor_kind: string }>(
    "SELECT payload, actor_kind FROM events WHERE type = 'system.config_changed' ORDER BY seq DESC LIMIT 1",
  );
  expect(ev?.actor_kind).toBe('owner');
  expect(JSON.parse(ev?.payload ?? '{}')).toMatchObject({ component: 'wiki_pages', page: 'water', answer: 'yes', checksum });
  expect(JSON.parse(ev?.payload ?? '{}').session_id).toBeTruthy();
  const shown = await call(d.port, 'GET', `${BASE}/pages/water`, { headers: browser });
  expect((shown.json as { data: unknown }).data).toMatchObject({ answer: 'yes', checksum });
  drop('water', page('water', { body: 'A newer text.' })); // a new version needs a new answer
  expect(readPage(folder, 'water')?.answer).toBeNull();
  expect((await post('/pages/water/answer', { answer: 'no', seal: sealOf('water', page('water', { body: 'A newer text.' })) })).status).toBe(200);
  expect(control('approved/water.json').checksum).toBe(checksum); // a no to the new text keeps the approved one
  drop('water');
  expect((await post('/pages/water/answer', { answer: 'no', seal })).status).toBe(200);
  expect(control('approved/water.json')).toBeNull(); // the approval taken back
});

test('a held page can only be turned down, and nothing is approved while FlowWeb is stopped', async () => {
  const held = page('held', { state: 'held', problems: ['key_fact_clash'] });
  drop('held', held);
  const seal = sealOf('held', held);
  expect((await post('/pages/held/answer', { answer: 'yes', seal })).status).toBe(409);
  expect((await post('/pages/held/answer', { answer: 'no', seal })).status).toBe(200);
  expect(control('decisions/held.json')).toMatchObject({ answer: 'no' });
  drop('fire');
  d.writer.run("UPDATE settings SET value = '{\"engaged\":true}', updated_by = 'system' WHERE key = 'kill_switch'");
  await expect.poll(() => control('pause/state.json')).toEqual({ v: 1, paused: true });
  const r = await post('/pages/fire/answer', { answer: 'yes', seal: sealOf('fire') });
  expect(r.status).toBe(409);
  expect(control('decisions/fire.json')).toBeNull();
  expect(control('approved/fire.json')).toBeNull();
});
