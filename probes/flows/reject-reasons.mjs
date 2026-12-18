// Probe for FW-C-250 (every thrown-out lead draft keeps a machine-readable reason): `pnpm probe flows/reject-reasons`.
// probe-timeout-s: 120
// Tier 0.
// Surfaces: a real fwd on a fresh FW_HOME (FW_VENDOR=fake) with the CLI token, draft files written into
// $FW_HOME/flows/neighborhood-activation/drafts/, and hosted/server/requests.mjs (pure, what the relay sends).
//
// The surface this probe expects:
//   POST /v1/supervisor/flows/{key}/drafts/{id}/reject [{ reason?, note? }] rejects the draft and keeps
//     reject_reason (the note, else the reason, else the code of the hold or gate that held it, else
//     'unspecified') and reject_code (one fixed code: no_email, off_fit, owner_declined, ...).
//   GET /v1/supervisor/flows/{key}/drafts lists reject_reason and reject_code on rejected drafts, and on
//     gate_blocked drafts from their first gate block.
//   POST /v1/flows/neighborhood-activation/review/run answers a review with rejects: { rejected: { <code>: n },
//     gate_blocked: { <code>: n } } for the last 7 days, and a learning line naming the codes.
//   A draft.reject request from the site carries reason and note to fwd.
//
// Proves, in order:
//   1. A reject with a reason code, one with a note in the Owner's words, and one with nothing each keep a
//      reason and a code on the draft; before, only status and rejected_at were kept.
//   2. A gate_blocked draft shows its gate code the same way.
//   3. The weekly review counts the last 7 days of thrown-out drafts by code and says so in its learnings.
//   4. The site passes a reject's reason and note on to fwd.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, freshHome, missing, probe, root } from '../c0/_lib.mjs';
import { api, startFwd } from '../lib/fwd.mjs';

const NAME = 'flows/reject-reasons';
const KEY = 'neighborhood-activation';
const SUP = `/v1/supervisor/flows/${KEY}`;

await probe(NAME, async () => {
  const home = realpathSync(freshHome('reject-reasons'));
  const dir = join(home, 'flows', KEY, 'drafts');
  mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const write = (id, over = {}) =>
    writeFileSync(
      join(dir, `${id}.json`),
      `${JSON.stringify({ flow: KEY, id, fire_id: 'f', lead_id: `lead:${id}`, channel: 'founder_email', subject: 'Hi', body: `Hello ${id}`, status: 'waiting_for_owner', created_at: new Date(now - 3600e3).toISOString(), ...over }, null, 2)}\n`,
    );
  write('r1');
  write('r2');
  write('r3', { held: 'needs_owner: At copilot every item waits for the Owner.' });
  write('g1', { status: 'gate_blocked', gate: { at: new Date(now - 3600e3).toISOString(), blocks: [{ code: 'dash', detail: 'a long dash' }], warns: [] } });

  const fwd = await startFwd(home, { env: { FW_VENDOR: 'fake' } });
  try {
    // 1. Three rejects, each keeping why.
    const rej = (id, body) => api(fwd.port, 'POST', `${SUP}/drafts/${id}/reject`, { auth: fwd.token, body });
    const a = await rej('r1', { reason: 'no_email' });
    check(a.status === 200, `a reject with reason no_email answered ${a.status}: ${a.text.slice(0, 200)}`);
    const b = await rej('r2', { note: 'A brewery, not our crowd' });
    check(b.status === 200, `a reject with a note answered ${b.status}: ${b.text.slice(0, 200)}`);
    const c = await api(fwd.port, 'POST', `${SUP}/drafts/r3/reject`, { auth: fwd.token });
    check(c.status === 200, `a reject with no body answered ${c.status}`);
    const bad = await rej('g1', { reason: 'meh' });
    check(bad.status === 400, `a reject with an unknown reason answered ${bad.status}, want 400`);

    const list = await api(fwd.port, 'GET', `${SUP}/drafts`, { auth: fwd.token });
    check(list.status === 200, `GET drafts answered ${list.status}`);
    const by = Object.fromEntries((list.json?.data ?? []).map((d) => [d.id, d]));
    if (by.r1?.reject_code === undefined) missing('a rejected draft carries no reject_code (row FW-C-250)');
    const want = {
      r1: ['no_email', 'no_email'],
      r2: ['A brewery, not our crowd', 'off_fit'],
      r3: ['needs_owner', 'owner_declined'],
      // 2. The gate_blocked draft shows its gate code.
      g1: ['dash', 'hard_rule'],
    };
    for (const [id, [reason, code]] of Object.entries(want))
      check(
        by[id]?.reject_reason === reason && by[id]?.reject_code === code,
        `${id} shows ${by[id]?.reject_reason} / ${by[id]?.reject_code}, want ${reason} / ${code}`,
      );

    // 3. The weekly review counts them by code.
    const rv = await api(fwd.port, 'POST', `/v1/flows/${KEY}/review/run`, { auth: fwd.token });
    check(rv.status === 200, `review/run answered ${rv.status}: ${rv.text.slice(0, 200)}`);
    const r = rv.json?.data ?? {};
    const rej7 = r.rejects?.rejected ?? {};
    check(
      rej7.no_email === 1 && rej7.off_fit === 1 && rej7.owner_declined === 1,
      `the review counts ${JSON.stringify(r.rejects)}, want one each of no_email, off_fit and owner_declined`,
    );
    check(r.rejects?.gate_blocked?.hard_rule === 1, `the review counts gate_blocked ${JSON.stringify(r.rejects?.gate_blocked)}`);
    const line = (r.learnings ?? []).find((l) => /thrown out/.test(l)) ?? '';
    check(/off_fit/.test(line) && /no_email/.test(line), `no learning names the thrown-out codes: ${JSON.stringify(r.learnings)}`);
  } finally {
    await fwd.stop();
  }

  // 4. The site passes reason and note to fwd.
  const { draftRequestOf, fwdCallFor } = await import(pathToFileURL(join(root, 'hosted/server/requests.mjs')).href);
  const req = draftRequestOf('POST', `/supervisor/flows/${KEY}/drafts/d1/reject`, { reason: 'duplicate', note: 'Same organizer' });
  check(!req.error, `the site refused a reject with a reason code: ${req.error}`);
  const call = fwdCallFor(req);
  check(
    call?.body?.reason === 'duplicate' && call?.body?.note === 'Same organizer',
    `the relay sends ${JSON.stringify(call?.body)}, want the reason and the note`,
  );
});
