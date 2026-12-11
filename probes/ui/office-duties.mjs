// Probe for FW-C-233 (daily duties): `pnpm probe ui/office-duties`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/office/Department.tsx (checks in probes/ui/office-duties.spec.tsx, vitest in jsdom
// against a fetch stub answering GET /v1/office and recording POSTs), and the web token check. fwd keeps duties in
// settings('office_duties') (packages/daemon/src/office/duties.ts) and makes each one today's to-do at its time.
//
// Proves, in order:
//   1. A seat held by an agent has a Daily duty: what to do, at what time, notes; Start this duty is one write:
//      POST /v1/team/{team}/{role} { duty: { name, time, notes } }.
//   2. A duty that is on says when it runs and when it last ran, and Pause is { duty: { on: false } }.
//   3. Remove is { duty: { remove: true } }.
//   4. A seat a person holds has no duty.
//   5. Every colour is a token.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/office-duties';

await probe(NAME, async () => {
  if (!existsSync(join(root, 'packages/daemon/src/office/duties.ts')))
    missing('packages/daemon/src/office/duties.ts does not exist (row FW-C-233)');
  const mods = join(root, 'packages/web/node_modules');
  const cfgFile = join(tmpDir('office-duties'), 'vitest.config.mjs');
  writeFileSync(
    cfgFile,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/office-duties.spec.tsx')], testTimeout: 30000 },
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
  check(out.status === 0, `the daily duty checks failed (exit ${out.status}):\n${failed.join('\n') || text.slice(-800)}`);
  check(/Tests\s+4 passed/.test(text), `expected 4 daily duty checks to pass:\n${text.slice(-400)}`);

  const tokens = spawnSync('node', [join(root, 'packages/web/scripts/check-tokens.mjs')], {
    cwd: join(root, 'packages/web'),
    encoding: 'utf8',
    timeout: 60000,
  });
  check(tokens.status === 0, `the token check failed:\n${(tokens.stdout ?? '') + (tokens.stderr ?? '')}`);
});
