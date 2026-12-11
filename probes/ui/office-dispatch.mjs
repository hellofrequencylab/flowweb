// Probe for FW-C-237 (hand out work from the CEO's panel): `pnpm probe ui/office-dispatch`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/office/Department.tsx (checks in probes/ui/office-dispatch.spec.tsx, vitest in jsdom
// against a fetch stub answering GET /v1/office and recording POSTs), and the web token check. fwd keeps jobs in
// settings('office_jobs') (packages/daemon/src/office/jobs.ts): each seat does its part, then the CEO reviews every
// part, may send one back once, and writes the Owner one answer.
//
// Proves, in order:
//   1. The CEO's panel has Hand out work; a direction with two parts is one write:
//      POST /v1/team/{team}/ceo { dispatch: { direction, work: [{ role, task }, ...] } }.
//   2. Hand it out waits for a direction and a to-do for every part, and offers at most five parts.
//   3. Work handed out shows each job, where each part is, and whether the answer waits on the Owner.
//   4. A CEO seat a person holds cannot hand out work.
//   5. Every colour is a token.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/office-dispatch';

await probe(NAME, async () => {
  if (!existsSync(join(root, 'packages/daemon/src/office/jobs.ts')))
    missing('packages/daemon/src/office/jobs.ts does not exist (row FW-C-236, which FW-C-237 builds on)');
  const mods = join(root, 'packages/web/node_modules');
  const cfgFile = join(tmpDir('office-dispatch'), 'vitest.config.mjs');
  writeFileSync(
    cfgFile,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/office-dispatch.spec.tsx')], testTimeout: 30000 },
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
  check(out.status === 0, `the hand out work checks failed (exit ${out.status}):\n${failed.join('\n') || text.slice(-800)}`);
  check(/Tests\s+4 passed/.test(text), `expected 4 hand out work checks to pass:\n${text.slice(-400)}`);

  const tokens = spawnSync('node', [join(root, 'packages/web/scripts/check-tokens.mjs')], {
    cwd: join(root, 'packages/web'),
    encoding: 'utf8',
    timeout: 60000,
  });
  check(tokens.status === 0, `the token check failed:\n${(tokens.stdout ?? '') + (tokens.stderr ?? '')}`);
});
