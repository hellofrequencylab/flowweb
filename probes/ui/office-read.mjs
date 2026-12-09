// Probe for FW-C-222 (the Office read: who is working now, and where): `pnpm probe ui/office-read`.
// probe-timeout-s: 180
// Tier 0.
// Surfaces: a real fwd on a fresh FW_HOME (CLI token), GET /v1/office and the Supervisor controls, and
// hosted/relay/fw-relay.mjs (source) so flowweb.app can read the same thing.
//
// The surface this probe expects (Claude Design handoff design_handoff_flowweb_office/README.md):
//   GET /v1/office -> { seats: { max, used }, build_runs, kill_switch, paused, waiting_on_you, open_cards,
//     buildings: [{ team, label, brand, ceo: { id, name }, leadership, working_now, waiting_on_you, done_today,
//       departments: [{ key, label, lead, hired, members, working, waiting, done_today,
//         items: [{ id, kind: flow | run, name, owner, status: running | checking | waiting | next | held | off,
//           gate, reason, dial, running, checking, drafts_waiting, open_asks, done_today, failed_today }] }] }],
//     pool: [{ id, name, title }], building: [{ id, name, title }] }
//
// Proves, in order:
//   1. A fresh fwd answers the Office: the Owner's team first with CEO Kevin, the six departments in floor
//      order, only Operations and Finance hired (CEO, COO and CFO start on), the staff pool and the building.
//   2. Nothing is invented: no seat used, nobody working, every shipped flow listed once and off.
//   3. Turning a flow on moves it out of "off" in its department, and still nobody is working.
//   4. The relay mirrors /office for the hosted site.
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { check, freshHome, probe, root } from '../c0/_lib.mjs';
import { api, startFwd } from '../lib/fwd.mjs';

const NAME = 'ui/office-read';
const DEPTS = ['marketing', 'sales', 'operations', 'customers', 'finance', 'build'];
const STATUSES = ['running', 'checking', 'waiting', 'next', 'held', 'off'];

await probe(NAME, async () => {
  const f = await startFwd(realpathSync(freshHome('office-read')), { env: { FW_VENDOR: 'fake' } });
  try {
    const read = async () => {
      const g = await api(f.port, 'GET', '/v1/office', { auth: f.token });
      check(g.status === 200, `GET /v1/office answered ${g.status}: ${g.text.slice(0, 200)}`);
      check(typeof g.json?.as_of === 'string', 'the Office read carries no as_of');
      return g.json.data;
    };

    // ---- 1. shape --------------------------------------------------------------------------------------------
    let o = await read();
    check(Number.isInteger(o?.seats?.max) && o.seats.max >= 1, `seats is ${JSON.stringify(o?.seats)}`);
    check(typeof o.kill_switch === 'boolean' && typeof o.paused === 'boolean', 'kill_switch or paused is missing');
    check(Number.isInteger(o.waiting_on_you), `waiting_on_you is ${o.waiting_on_you}`);
    const main = o.buildings?.[0];
    check(main?.team === 'main', `the first building is ${main?.team}, want main`);
    check(main.ceo?.id === 'ceo' && main.ceo?.name === 'Kevin', `the main CEO is ${JSON.stringify(main.ceo)}`);
    const keys = main.departments?.map((d) => d.key);
    check(JSON.stringify(keys) === JSON.stringify(DEPTS), `departments are ${JSON.stringify(keys)}`);
    const hired = main.departments.filter((d) => d.hired).map((d) => d.key).sort();
    check(JSON.stringify(hired) === JSON.stringify(['finance', 'operations']), `hired departments are ${hired}`);
    for (const d of main.departments) {
      check(typeof d.label === 'string' && d.label.length > 0, `${d.key} has no label`);
      check(Array.isArray(d.items) && Array.isArray(d.members), `${d.key} has no items or members list`);
    }
    check(Array.isArray(o.pool) && o.pool.length >= 8, `the staff pool has ${o.pool?.length} people`);
    const fixtures = (o.building ?? []).map((b) => b.id);
    for (const id of ['scheduler', 'gates', 'watchdog', 'receipts'])
      check(fixtures.includes(id), `the building has no ${id}: ${fixtures}`);

    // ---- 2. nothing invented ---------------------------------------------------------------------------------
    check(o.seats.used === 0 && o.build_runs === 0, `a fresh fwd uses ${o.seats.used} seats and ${o.build_runs} runs`);
    const items = () =>
      o.buildings.flatMap((b) => b.departments.flatMap((d) => d.items.map((i) => ({ ...i, dept: d.key }))));
    for (const b of o.buildings) check(b.working_now === 0, `${b.team} says ${b.working_now} working on a fresh fwd`);
    const flows = (await api(f.port, 'GET', '/v1/supervisor', { auth: f.token })).json?.data?.flows ?? [];
    check(flows.length > 0, 'the Supervisor lists no flows');
    for (const fl of flows.filter((x) => !x.archived)) {
      const hits = items().filter((i) => i.id === fl.key);
      check(hits.length === 1, `flow ${fl.key} is in the Office ${hits.length} times`);
      check(hits[0].status === 'off' && hits[0].kind === 'flow', `flow ${fl.key} is ${hits[0].status} while off`);
    }
    for (const i of items()) check(STATUSES.includes(i.status), `item ${i.id} has status ${i.status}`);

    // ---- 3. a flow turned on ---------------------------------------------------------------------------------
    const key = 'host-moments';
    const on = await api(f.port, 'POST', `/v1/supervisor/flows/${key}/enable`, { auth: f.token });
    check(on.status === 200, `turning ${key} on answered ${on.status}: ${on.text.slice(0, 200)}`);
    o = await read();
    const hm = items().find((i) => i.id === key);
    check(hm?.dept === 'marketing', `${key} sits in ${hm?.dept}, want marketing`);
    check(hm.status !== 'off' && hm.status !== 'running', `${key} is ${hm.status} after turning on with nothing in flight`);
    check(typeof hm.reason === 'string' && hm.reason.length > 0, `${key} gives no reason`);
    check(o.seats.used === 0, `turning a flow on used ${o.seats.used} seats`);
  } finally {
    await f.stop();
  }

  // ---- 4. the relay ------------------------------------------------------------------------------------------
  const relay = readFileSync(join(root, 'hosted/relay/fw-relay.mjs'), 'utf8');
  check(/put\(\s*['"`]\/office['"`]/.test(relay), 'the relay does not mirror /office');
});
