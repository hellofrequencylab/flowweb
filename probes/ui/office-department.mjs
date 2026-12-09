// Probe for FW-C-224 (an opened department of the Office): `pnpm probe ui/office-department`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/office/Department.tsx through OfficePage.tsx (its checks are in
// probes/ui/office-department.spec.tsx, vitest in jsdom against a fetch stub answering GET /v1/office and
// recording POSTs), and the web token check.
//
// Proves, in order:
//   1. Tapping an office opens its department: people, and its work in Up next, In progress, Waiting on you
//      and Done today; Whole floor goes back.
//   2. Run now and a new owner go to fwd's existing writes (POST /v1/supervisor/flows/{key}/run and
//      POST /v1/team/{team}/{role} { assign_flow }).
//   3. A department that is not hired can hire its chief (POST /v1/team/{team}/{role} { enabled: true }).
//   4. The shared staff and the building open without controls.
//   5. Every colour is a token.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/office-department';

await probe(NAME, async () => {
  if (!existsSync(join(root, 'packages/web/src/office/Department.tsx')))
    missing('packages/web/src/office/Department.tsx does not exist (row FW-C-224)');
  const mods = join(root, 'packages/web/node_modules');
  const cfgFile = join(tmpDir('office-department'), 'vitest.config.mjs');
  writeFileSync(
    cfgFile,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/office-department.spec.tsx')], testTimeout: 30000 },
    }).replace(/}$/, '')}, resolve: { alias: [
      { find: /^react(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react`)} + '$1' },
      { find: /^react-dom(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react-dom`)} + '$1' },
      { find: '@testing-library/react', replacement: ${JSON.stringify(`${mods}/@testing-library/react`)} },
    ] } };\n`,
  );
  const out = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', '--config', cfgFile], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
  });
  const text = `${out.stdout ?? ''}${out.stderr ?? ''}`;
  const failed = text.split('\n').filter((l) => /✗|×|FAIL|AssertionError|Error:/.test(l)).slice(0, 8);
  check(out.status === 0, `the department checks failed (exit ${out.status}):\n${failed.join('\n') || text.slice(-800)}`);
  check(/Tests\s+4 passed/.test(text), `expected 4 department checks to pass:\n${text.slice(-400)}`);

  const tokens = spawnSync('node', [join(root, 'packages/web/scripts/check-tokens.mjs')], {
    cwd: join(root, 'packages/web'),
    encoding: 'utf8',
    timeout: 60000,
  });
  check(tokens.status === 0, `the token check failed:\n${(tokens.stdout ?? '') + (tokens.stderr ?? '')}`);
});
