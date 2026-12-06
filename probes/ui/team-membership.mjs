// Owner review candidate for the business Team contract.
// probe-timeout-s: 120
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { requestOf, fwdCallFor } from '../../hosted/server/requests.mjs';
import { freshHome, probe } from '../c0/_lib.mjs';
import { api, startFwd } from '../lib/fwd.mjs';

const ACTIVE = ['ceo', 'cfo', 'coo'];
const OPTIONAL = ['cco', 'cmo', 'cro', 'cto'];

await probe('ui/team-membership', async () => {
  const home = realpathSync(freshHome('team-membership'));
  const start = () => startFwd(home, { env: { FW_VENDOR: 'fake' } });
  let server = await start();
  const request = (method, path, body, auth = server.token) =>
    api(server.port, method, path, { auth, body });
  const teams = async () => {
    const response = await request('GET', '/v1/team');
    assert.equal(response.status, 200);
    return response.json.data.teams;
  };
  const findTeam = async (key) => {
    const team = (await teams()).find((candidate) => candidate.key === key);
    assert.ok(team, `Expected team ${key}`);
    return team;
  };
  const member = async (team, id) => (await findTeam(team)).members.find((role) => role.id === id);
  const edit = (team, id, body, auth) => request('POST', `/v1/team/${team}/${id}`, body, auth);
  const ok = (response) => assert.ok(response.status >= 200 && response.status < 300, response.text);

  try {
    const main = await findTeam('main');
    assert.deepEqual(
      main.members.filter((role) => role.enabled === true).map((role) => role.id).sort(),
      ACTIVE,
      'A fresh team needs explicit CEO, COO, and CFO membership',
    );
    assert.deepEqual(
      main.members.filter((role) => role.enabled === false).map((role) => role.id).sort(),
      OPTIONAL,
    );
    for (const role of main.members) {
      assert.equal(role.voice ?? null, null, `Unexpected preset voice for ${role.id}`);
      assert.equal(role.theme ?? null, null, `Unexpected preset theme for ${role.id}`);
    }

    const hosted = requestOf('POST', '/team/main/cmo', { enabled: false });
    assert.equal(hosted?.kind, 'team.edit', hosted?.error);
    assert.deepEqual(fwdCallFor(hosted), {
      method: 'POST', path: '/team/main/cmo', body: { enabled: false },
    });
    assert.equal((await edit('main', 'cmo', { enabled: true }, null)).status, 401);

    ok(await edit('main', 'cmo', { enabled: true }));
    ok(await edit('main', 'cmo', { settings: { name: 'Example', voice: 'Clear and direct', theme: 'sage' } }));
    ok(await edit('main', 'cmo', { enabled: false }));
    assert.equal((await member('main', 'cmo')).enabled, false);

    ok(await edit('main', 'host-activation', { title: 'Host Activation Manager', reports_to: 'coo', enabled: true }));
    ok(await edit('main', 'city-lead', { title: 'City Lead', reports_to: 'host-activation', enabled: true }));
    const beforeCycle = await findTeam('main');
    assert.equal((await edit('main', 'coo', { reports_to: 'city-lead' })).status, 400);
    assert.deepEqual(await findTeam('main'), beforeCycle, 'Rejecting a cycle must preserve the team');
    ok(await edit('main', 'host-activation', { enabled: false }));
    assert.equal((await member('main', 'city-lead')).reports_to, 'host-activation');
    assert.equal((await member('main', 'city-lead')).enabled, true);

    await server.stop();
    server = await start();
    assert.equal((await member('main', 'city-lead')).reports_to, 'host-activation');
    ok(await edit('main', 'cmo', { enabled: true }));
    const restored = await member('main', 'cmo');
    assert.equal(restored.name, 'Example');
    assert.equal(restored.voice, 'Clear and direct');
    assert.equal(restored.theme, 'sage');
    ok(await edit('main', 'cmo', { name: 'Updated with a legacy write' }));
    assert.equal((await member('main', 'cmo')).theme, 'sage');
    assert.equal((await member('main', 'cmo')).enabled, true);
  } finally {
    await server.stop();
  }
});
