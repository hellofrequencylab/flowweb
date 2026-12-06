// Owner review candidate for guided Team setup.
// probe-timeout-s: 120
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { fwdCallFor, requestOf } from '../../hosted/server/requests.mjs';
import { freshHome, probe } from '../c0/_lib.mjs';
import { api, startFwd } from '../lib/fwd.mjs';

await probe('ui/team-setup', async () => {
  const home = realpathSync(freshHome('team-setup'));
  const start = () => startFwd(home, { env: { FW_VENDOR: 'fake' } });
  let server = await start();
  const call = (method, path, body, auth = server.token) => api(server.port, method, path, { body, auth });
  const post = async (path, body) => {
    const result = await call('POST', path, body);
    assert.equal(result.status, 200, result.text);
    return result.json.data;
  };
  const get = async (key) => {
    const result = await call('GET', '/v1/team');
    assert.equal(result.status, 200, result.text);
    const team = result.json.data.teams.find((entry) => entry.key === key);
    assert.ok(team, `Expected team ${key}`);
    return team;
  };
  const edit = (key, role, setup) => post(`/v1/team/${key}/${role}`, { setup });
  const main = '/v1/team/main/ceo';
  const brief = { setup: { kind: 'brief', revision: 0, fields: { offer: 'Community events' } } };
  try {
    assert.equal((await call('POST', main, brief, null)).status, 401);
    await post(main, brief);
    const hosted = requestOf('POST', '/team/main/ceo', brief);
    assert.equal(hosted.kind, 'team.edit');
    assert.deepEqual(fwdCallFor(hosted), { method: 'POST', path: '/team/main/ceo', body: brief });
    assert.equal((await call('POST', main, brief)).status, 400, 'Reject stale edits');
    await post('/v1/projects', { slug: 'setup-test', name: 'Setup test' });
    const projects = (await call('GET', '/v1/projects')).json.data;
    const project = projects.find((entry) => entry.slug === 'setup-test');
    assert.ok(project);
    const labels = `/v1/projects/${encodeURIComponent(project.id)}/labels`;
    await post(labels, { brand: 'Survey Business' });
    assert.deepEqual((await get('survey-business')).setup.brief, {});
    await edit('survey-business', 'coo', { kind: 'profile', revision: 0, fields: {
      name: 'Example COO', result: 'Schedule first events', age: '30–44', exactAge: '38', warmth: '5',
    } });
    await edit('survey-business', 'ceo', { kind: 'mood', revision: 1, fields: { age: '45–59', warmth: '2' } });
    const preserved = (await get('survey-business')).setup;
    assert.equal(preserved.profiles.coo.age, '30–44');
    assert.equal(preserved.profiles.coo.warmth, '5');
    assert.equal(preserved.mood.age, '45–59');
    await edit('survey-business', 'ceo', {
      kind: 'mood', revision: 2, fields: { age: '60+', warmth: '3' }, include: ['coo'],
    });
    assert.equal((await get('survey-business')).setup.profiles.coo.exactAge, undefined);
    assert.equal((await get('survey-business')).setup.profiles.coo.age, '60+');
    await edit('survey-business', 'ceo', { kind: 'undo', revision: 3 });
    await post('/v1/team/survey-business/coo', { enabled: false });
    assert.equal((await get('survey-business')).members.find((entry) => entry.id === 'coo').enabled, false);
    assert.equal((await get('survey-business')).setup.profiles.coo.result, 'Schedule first events');
    await post(labels, { brand: 'Renamed Business' });

    await server.stop();
    server = await start();
    const reloaded = await get('renamed-business');
    assert.equal(reloaded.setup.profiles.coo.exactAge, '38');
    assert.equal(reloaded.setup.mood.age, '45–59');
    assert.deepEqual((await get('main')).setup.brief, { offer: 'Community events' });
    assert.deepEqual((await get('main')).setup.profiles, {});
  } finally {
    await server.stop();
  }
});
