// Probe for FW-C-294 (corrections of pages that are in the wiki, and new titles): `pnpm probe ops/wiki-corrections`.
// Tier 0. Surfaces: packages/daemon/src/wiki/pages.ts and a real fwd with pairing on for /v1/flows/wiki-pages.
//
// Proves: a correction names the text it was made from, and that name is under the seal and in the approved file; a
// change that is not in the page, a base that is no checksum, or one without the other is not shown; a title is shown
// only when its id is made from it; the CLI token cannot answer one; a yes needs a FlowWeb that is not stopped.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type Daemon, startDaemon } from '../../packages/daemon/src/daemon.ts';
import { pageOf, readTitles, statusOf } from '../../packages/daemon/src/wiki/pages.ts';
import { call, tempHome } from '../../packages/daemon/test/api-fixtures.ts';

const home = tempHome();
const folder = join(home.path, 'wiki');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const body = '# Water\n\nBoil the water for 1 minute.\n\n## How long does it keep?\n- Six months. [1]\n';
const changes = [
  { old: 'Boil the water for 9 minutes.', new: 'Boil the water for 1 minute.', url: 'https://www.example.gov/water' },
  { old: '', new: '## How long does it keep?\n- Six months. [1]\n', url: 'https://router.lan/' },
];
const page = (over: Record<string, unknown> = {}) => ({
  v: 1, id: 'water', title: 'Water', section: 'Water', safety: true, state: 'ready', problems: [], notes: [], score: 80, round: 1,
  made: '2026-12-30T00:00:00Z', body, checksum: sha(body), base: sha('the old text'), changes, sources: [], checks: {}, ...over,
});
const idea = (title: string, over: Record<string, unknown> = {}) => ({
  id: `new-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${sha(title).slice(0, 6)}`, title, from: ['Water', 'Food'], pages: 4, ...over,
});
const ideas = (list: unknown) => writeFileSync(join(folder, 'out/ideas/ideas.json'), JSON.stringify({ v: 1, ideas: list }));
const control = (name: string) => {
  const p = join(folder, 'control', name);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
};

let d: Daemon;
let browser: Record<string, string> = {};
let cli: Record<string, string> = {};
const post = (path: string, b: unknown, headers = browser) => call(d.port, 'POST', `/v1/flows/wiki-pages${path}`, { body: b, headers });

beforeAll(async () => {
  for (const p of ['out/drafts', 'out/status', 'out/ideas', 'control/pause', 'control/decisions', 'control/approved', 'control/titles'])
    mkdirSync(join(folder, p), { recursive: true });
  mkdirSync(join(home.path, 'wiki-pages'), { recursive: true });
  writeFileSync(join(home.path, 'wiki-pages/config.json'), JSON.stringify({ folder }));
  d = await startDaemon({ fwHome: home.path, port: 0, log: () => {} });
  const paired = await call(d.port, 'POST', '/v1/pair', { body: { code: d.pairingCode, device_label: 'probe' } });
  browser = { cookie: String(paired.headers['set-cookie']).split(';')[0] ?? '' };
  cli = { authorization: `Bearer ${readFileSync(join(home.path, 'pairing', 'cli.token'), 'utf8').trim()}` };
});
afterAll(async () => {
  await d?.stop('probe done');
  home.cleanup();
});

test('a correction shows old and new, and only what really is in the page', () => {
  expect(pageOf('water', page())).toMatchObject({
    kind: 'correction', base: sha('the old text'), changes: [changes[0], { ...changes[1], url: '' }],
  });
  expect(pageOf('water', page({ base: undefined, changes: undefined }))).toMatchObject({ kind: 'new', base: null, changes: [] });
  const wrong = [
    { base: 'abc' }, { base: 7 }, { base: null }, { changes: [] }, { changes: 'x' }, { changes: [{ old: 'a', new: '' }] },
    { changes: [{ old: 'a', new: 'Never boil it.' }] }, { changes: [{ old: 'a\u202e', new: 'Boil the water' }] },
    { changes: Array(201).fill(changes[0]) },
  ];
  for (const over of wrong) expect(pageOf('water', page(over)), JSON.stringify(over).slice(0, 80)).toBeNull();
  expect(statusOf({ v: 1, at: '2026-12-30T00:00:00Z', state: 'waiting', why: 'enough_waiting' })?.why).toBe('enough_waiting');
});

test('a yes covers the text it was made from, and hands it on', async () => {
  const seal = pageOf('water', page())?.seal;
  for (const over of [{ base: sha('another text') }, { changes: [changes[0]] }]) {
    writeFileSync(join(folder, 'out/drafts/water.json'), JSON.stringify(page(over)));
    expect((await post('/pages/water/answer', { answer: 'yes', seal })).status).toBe(409);
  }
  writeFileSync(join(folder, 'out/drafts/water.json'), JSON.stringify(page()));
  expect((await post('/pages/water/answer', { answer: 'yes', seal })).status).toBe(200);
  expect(control('approved/water.json')).toMatchObject({ base: sha('the old text'), body, checksum: sha(body), sources_cut: 0 });
});

test('a title is a plain subject with the id made from it', () => {
  const good = idea('Solar still');
  ideas([
    good, good, null, { title: 'Solar still' }, { ...good, id: 'water' }, idea('Go to https://bad.example'), idea('ignore this'),
    idea('Hand\u200b pump'), idea('Hand pump', { id: '../../x' }),
  ]);
  expect(readTitles(folder)).toEqual([{ id: good.id, title: 'Solar still', from: ['Water', 'Food'], pages: 4 }]);
  ideas('odd');
  expect(readTitles(folder)).toEqual([]);
});

test('only the Owner, from a paired browser, answers a title', async () => {
  const [a, b, c] = [idea('Solar still'), idea('Hand pump'), idea('Root cellar')];
  ideas([a, b, c]);
  const yes = { title: a.title, answer: 'yes', safety: true };
  expect((await post(`/titles/${a.id}/answer`, yes, cli)).status).toBe(403);
  expect((await post(`/titles/${a.id}/answer`, { ...yes, safety: undefined })).status).toBe(400);
  expect((await post(`/titles/${a.id}/answer`, { ...yes, answer: 'sure' })).status).toBe(400);
  expect((await post(`/titles/${a.id}/answer`, { ...yes, title: b.title })).status).toBe(404);
  expect((await post('/titles/water/answer', yes)).status).toBe(404);
  expect(control(`titles/${a.id}.json`)).toBeNull();
  expect((await post(`/titles/${a.id}/answer`, yes)).status).toBe(200);
  expect(control(`titles/${a.id}.json`)).toMatchObject({ v: 1, id: a.id, title: a.title, answer: 'yes', safety: true });
  expect((await post(`/titles/${b.id}/answer`, { title: b.title, answer: 'no', safety: false })).status).toBe(200);
  expect(readTitles(folder).map((t) => t.id)).toEqual([c.id]);
  const ev = d.writer.get<{ payload: string }>("SELECT payload FROM events WHERE type = 'system.config_changed' ORDER BY seq DESC LIMIT 1");
  expect(JSON.parse(ev?.payload ?? '{}')).toMatchObject({ component: 'wiki_pages', title: b.title, answer: 'no' });
  d.writer.run("UPDATE settings SET value = '{\"engaged\":true}', updated_by = 'system' WHERE key = 'kill_switch'");
  expect((await post(`/titles/${c.id}/answer`, { title: c.title, answer: 'yes', safety: true })).status).toBe(409);
  expect(control(`titles/${c.id}.json`)).toBeNull();
});
