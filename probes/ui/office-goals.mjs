// Probe for FW-C-240 (standing goals on the Leadership bar): `pnpm probe ui/office-goals`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/office/Goals.tsx and CeoBar.tsx (checks in probes/ui/office-goals.spec.tsx, vitest in
// jsdom against a fetch stub answering GET /v1/office and recording POSTs), and the web token check. fwd keeps
// goals in settings('office_goals') (packages/daemon/src/office/goals.ts, FW-C-239).
//
// Proves, in order:
//   1. Goals on the Leadership bar starts a goal for a seat: POST /v1/team/{team}/{role} { goal: { goal } }.
//   2. A waiting proposal shows on the bar (and its count on the button); Reject sends the verdict with its reason.
//   3. A sleeping goal says why and wakes in one press; a running goal stops in one press.
//   4. Goals stay on the bar when a person holds the CEO seat; a seat that already keeps a goal is not offered.
//   5. Every colour is a token.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/office-goals';

await probe(NAME, async () => {
  if (!existsSync(join(root, 'packages/web/src/office/Goals.tsx')))
    missing('packages/web/src/office/Goals.tsx does not exist');
  const mods = join(root, 'packages/web/node_modules');
  const cfgFile = join(tmpDir('office-goals'), 'vitest.config.mjs');
  writeFileSync(
    cfgFile,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/office-goals.spec.tsx')], testTimeout: 30000 },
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
  check(out.status === 0, `the standing goals checks failed (exit ${out.status}):\n${failed.join('\n') || text.slice(-800)}`);
  check(/Tests\s+4 passed/.test(text), `expected 4 standing goals checks to pass:\n${text.slice(-400)}`);

  const tokens = spawnSync('node', [join(root, 'packages/web/scripts/check-tokens.mjs')], {
    cwd: join(root, 'packages/web'),
    encoding: 'utf8',
    timeout: 60000,
  });
  check(tokens.status === 0, `the token check failed:\n${(tokens.stdout ?? '') + (tokens.stderr ?? '')}`);
});
