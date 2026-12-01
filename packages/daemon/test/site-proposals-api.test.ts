// FW-C-187: fwd's proposal routes are wired and answer plainly for a project with no site.
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type Daemon, startDaemon } from '../src/daemon.ts';
import { call, IDS, seed, tempHome } from './api-fixtures.ts';

const home = tempHome();
let d: Daemon;
beforeAll(async () => {
  seed(home.path);
  d = await startDaemon({ fwHome: home.path, port: 0, devNoAuth: true, log: () => {} });
});
afterAll(async () => {
  await d?.stop('test done');
  home.cleanup();
});
const path = (ref: string) => `/v1/projects/${ref}/site/proposals`;
const body = { copy_id: 'c1', title: 'New banner', by: 'toni@example.com', role: 'helper' };

test('a project with no site has no proposals and cannot be proposed to', async () => {
  const list = await call(d.port, 'GET', path(IDS.project));
  expect(list.status).toBe(200);
  expect(list.json.data).toEqual([]);
  const res = await call(d.port, 'POST', path(IDS.project), { body });
  expect(res.status).toBe(404);
  expect(JSON.stringify(res.json)).toMatch(/fw site connect/);
});

test('an unknown project is a 404, not a crash', async () => {
  expect((await call(d.port, 'POST', path('nope'), { body })).status).toBe(404);
  expect((await call(d.port, 'GET', path('nope'))).status).toBe(404);
});
