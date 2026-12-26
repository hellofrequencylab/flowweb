// Probe for FW-C-252 (one way to say yes: Approve, Change, Skip, Undo): `pnpm probe flows/one-yes`.
// probe-timeout-s: 180
// Tier 0.
// Surfaces: a real fwd on a fresh FW_HOME (FW_VENDOR=fake) with the CLI token and draft files in
// $FW_HOME/flows/neighborhood-activation/drafts/; hosted/server/requests.mjs (requestOf, fwdCallFor: what
// the site asks for and what the relay sends); packages/web/src/flows (FlowParts on ActivationPage and
// FlowCopyPage); and the component checks in probes/flows/one-yes.spec.tsx, run with vitest in jsdom.
//
// The surface this probe expects:
//   POST /v1/supervisor/flows/{key}/drafts/{id}/restore puts a rejected draft back to waiting_for_owner
//     without rejected_at, reject_reason or reject_code; a draft already waiting answers 200 unchanged; a
//     gate_blocked draft answers 409.
//   requestOf('POST', '/supervisor/flows/<key>/drafts/<id>/restore') is { kind: 'flow.edit', flow: <key>,
//     draft_id: null, payload: { draft_restore: <id> } } (no new request kind, no migration), and fwdCallFor
//     sends it as POST /supervisor/flows/<key>/drafts/<id>/restore.
//   A draft's toolbar holds Change and Skip (no Reject); a skip shows "Skipped ..." with an Undo button that
//     posts to .../restore. A site proposal with status open shows in Needs you as a list named "Site
//     changes" whose link opens /site.
//   ActivationPage and FlowCopyPage both render FlowParts (Now, Drafts, Results, Tune) and mark
//     flow-now, flow-drafts, flow-results and flow-tune; the copy page shows WhatsWorking.
//
// Proves, in order:
//   1. A skipped draft comes back on restore; a gate-blocked one does not.
//   2. The site asks for a restore through flow.edit and the relay sends it to fwd.
//   3. Both kinds of flow page have the same four parts.
//   4. The component checks pass (2 of them).
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, freshHome, missing, probe, root, tmpDir } from '../c0/_lib.mjs';
import { api, startFwd } from '../lib/fwd.mjs';

const NAME = 'flows/one-yes';
const KEY = 'neighborhood-activation';
const SUP = `/v1/supervisor/flows/${KEY}`;

await probe(NAME, async () => {
  // 1. Undo for a skip, on a real fwd.
  const home = realpathSync(freshHome('one-yes'));
  const dir = join(home, 'flows', KEY, 'drafts');
  mkdirSync(dir, { recursive: true });
  const at = new Date(Date.now() - 3600e3).toISOString();
  const write = (id, over = {}) =>
    writeFileSync(
      join(dir, `${id}.json`),
      `${JSON.stringify({ flow: KEY, id, fire_id: 'f', lead_id: `lead:${id}`, channel: 'founder_email', subject: 'Hi', body: `Hello ${id}`, status: 'waiting_for_owner', created_at: at, ...over }, null, 2)}\n`,
    );
  write('s1');
  write('g1', { status: 'gate_blocked', gate: { at, blocks: [{ code: 'dash', detail: 'a long dash' }], warns: [] } });
  const fwd = await startFwd(home, { env: { FW_VENDOR: 'fake' } });
  try {
    const post = (id, action, body) => api(fwd.port, 'POST', `${SUP}/drafts/${id}/${action}`, { auth: fwd.token, body });
    const rej = await post('s1', 'reject', { reason: 'not_a_fit' });
    check(rej.status === 200, `reject answered ${rej.status}: ${rej.text.slice(0, 200)}`);
    const back = await post('s1', 'restore', {});
    if (back.status === 404 || back.status === 405) missing('fwd has no draft restore route (row FW-C-252)');
    check(back.status === 200, `restore answered ${back.status}: ${back.text.slice(0, 200)}`);
    const list = await api(fwd.port, 'GET', `${SUP}/drafts`, { auth: fwd.token });
    const s1 = (list.json?.data ?? []).find((d) => d.id === 's1');
    check(s1?.status === 'waiting_for_owner', `a restored draft is ${s1?.status}, want waiting_for_owner`);
    check(!s1?.rejected_at && !s1?.reject_code && !s1?.reject_reason, 'a restored draft still carries its reject');
    const again = await post('s1', 'restore', {});
    check(again.status === 200, `restoring a waiting draft answered ${again.status}, want 200`);
    const blocked = await post('g1', 'restore', {});
    check(blocked.status === 409, `restoring a gate-blocked draft answered ${blocked.status}, want 409`);
  } finally {
    await fwd.stop();
  }

  // 2. The site and the relay.
  const req = await import(`${pathToFileURL(join(root, 'hosted/server/requests.mjs')).href}?probe=${Date.now()}`);
  const asked = req.requestOf('POST', `/supervisor/flows/${KEY}/drafts/s1/restore`, {});
  check(
    asked?.kind === 'flow.edit' && asked.flow === KEY && asked.draft_id === null && asked.payload?.draft_restore === 's1',
    `the site asks for a restore as ${JSON.stringify(asked)}`,
  );
  const call = req.fwdCallFor({ ...asked });
  check(
    call?.method === 'POST' && call.path === `/supervisor/flows/${KEY}/drafts/s1/restore`,
    `the relay sends a restore as ${JSON.stringify(call)}`,
  );
  check(req.requestOf('POST', `/supervisor/flows/${KEY}/drafts/bad id/restore`, {})?.error, 'a bad draft id is not refused');

  // 3. Both flow pages have the same four parts.
  for (const page of ['ActivationPage.tsx', 'FlowCopyPage.tsx']) {
    const src = readFileSync(join(root, 'packages/web/src/flows', page), 'utf8');
    check(/<FlowParts\s*\/>/.test(src), `${page} does not render FlowParts`);
    for (const id of ['flow-now', 'flow-drafts', 'flow-results', 'flow-tune'])
      check(src.includes(`<PartMark id="${id}"`), `${page} does not mark ${id}`);
  }
  check(
    /<WhatsWorking flow=\{flow\}/.test(readFileSync(join(root, 'packages/web/src/flows/FlowCopyPage.tsx'), 'utf8')),
    'a flow copy shows no results (WhatsWorking)',
  );

  // 4. The component checks.
  const mods = join(root, 'packages/web/node_modules');
  const cfg = join(tmpDir('one-yes'), 'vitest.config.mjs');
  writeFileSync(
    cfg,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/flows/one-yes.spec.tsx')], testTimeout: 30000 },
    }).replace(/}$/, '')}, resolve: { alias: [
      { find: /^react(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react`)} + '$1' },
      { find: /^react-dom(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react-dom`)} + '$1' },
      { find: '@testing-library/react', replacement: ${JSON.stringify(`${mods}/@testing-library/react`)} },
    ] } };\n`,
  );
  const r = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', '--config', cfg], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
  });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const failed = out.split('\n').filter((l) => /✗|×|FAIL|AssertionError|Error:/.test(l)).slice(0, 8);
  check(r.status === 0, `the one-yes checks failed (exit ${r.status}):\n${failed.join('\n') || out.slice(-800)}`);
  check(/Tests\s+2 passed/.test(out), `expected 2 one-yes checks to pass:\n${out.slice(-400)}`);
});
