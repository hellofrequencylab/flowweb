// Probe for FW-C-254 (the two real findings from the 2026-12-28 Aikido scan stay fixed):
// `pnpm probe security/aikido-scan-fixes`.
// probe-timeout-s: 180
// Tier 0.
// Surfaces: packages/daemon/src/pipeline/records.ts (endRun) and packages/web/src/flows/Today.tsx (the Today
// panel, FW-C-105). The component check is in probes/security/aikido-scan-fixes.spec.tsx, run with vitest in
// jsdom as probes/flows/today.mjs does.
//
// The surface this probe expects:
//   endRun(w, { run, to, failure_class, set }) refuses, before any SQL runs, a `set` key that is not a plain
//     lower-case column name, so a key can never carry SQL into the UPDATE text. A plain key still reaches it.
//   The Today panel opens an action's open_url only when it is an http(s) or mailto link: a javascript: or
//     data: link (any letter case) never reaches window.open.
//
// Proves, in order:
//   1. endRun throws on a key holding SQL, and no statement it ran carried that key.
//   2. endRun with a plain key writes `, branch = ?` into the UPDATE.
//   3. The Today panel check passes (1 of them).
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'security/aikido-scan-fixes';
const RECORDS_TS = join(root, 'packages/daemon/src/pipeline/records.ts');

await probe(NAME, async () => {
  if (!existsSync(RECORDS_TS)) missing('packages/daemon/src/pipeline/records.ts does not exist');
  const loader = pathToFileURL(join(root, 'node_modules/tsx/dist/loader.mjs')).href;
  // A stand-in writer: it records every SQL text and answers the run lookup; nothing else is needed to
  // reach the UPDATE. Whatever endRun does after the UPDATE may fail on the stand-in and is not judged.
  const code = `
    const m = await import(${JSON.stringify(pathToFileURL(RECORDS_TS).href)});
    const attempt = (set) => {
      const sql = [];
      const tx = {
        get: () => ({ id: 'run_1', work_order_id: 'wo_1', project_id: 'p', stream_id: null, agent_id: 'a', status: 'running', lease_id: null, failure_class: null, workspace_path: null, branch: null }),
        all: () => [],
        run: (s) => { sql.push(String(s)); return { changes: 1 }; },
        appendEvent: () => ({ seq: 1 }),
      };
      const w = { ...tx, transaction: (fn) => fn(tx) };
      let threw = null;
      try { m.endRun(w, { run: { id: 'run_1' }, to: 'failed', failure_class: 'agent_error', set }); }
      catch (e) { threw = String(e && e.message || e); }
      return { threw, sql };
    };
    console.log(JSON.stringify({
      bad: attempt({ "branch = 'x', status": 'done' }),
      good: attempt({ branch: 'claude/x' }),
    }));
  `;
  const t = spawnSync(process.execPath, ['--import', loader, '--input-type=module', '-e', code], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60000,
  });
  check(t.status === 0, `calling endRun failed: ${(t.stderr || t.stdout || '').slice(0, 600)}`);
  const got = JSON.parse(t.stdout.trim().split('\n').pop());
  const leaked = got.bad.sql.filter((s) => s.includes("branch = 'x'"));
  check(leaked.length === 0, `endRun put a set key holding SQL into the statement: ${leaked[0]}`);
  check(got.bad.threw !== null, 'endRun accepted a set key that is not a column name');
  const update = got.good.sql.find((s) => /UPDATE runs SET/.test(s));
  check(update !== undefined, `endRun with a plain key never reached the UPDATE: ${got.good.threw}`);
  check(/, branch = \?/.test(update), `the plain key is not in the UPDATE: ${update}`);

  // 3. The Today panel.
  const mods = join(root, 'packages/web/node_modules');
  const cfg = join(realpathSync(tmpDir('aikido-scan-fixes')), 'vitest.config.mjs');
  writeFileSync(
    cfg,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/security/aikido-scan-fixes.spec.tsx')], testTimeout: 30000 },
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
  check(r.status === 0, `the Today link check failed (exit ${r.status}):\n${failed.join('\n') || out.slice(-800)}`);
  check(/Tests\s+1 passed/.test(out), `expected 1 Today link check to pass:\n${out.slice(-400)}`);
});
