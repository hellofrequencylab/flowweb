// Probe for FW-C-223 (the Office floor on flowweb.app): `pnpm probe ui/office`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/office/OfficePage.tsx (its checks are in probes/ui/office.spec.tsx, vitest in
// jsdom against a fetch stub answering GET /v1/office), routeOf and tabOf from packages/web/src/shell/routes.ts,
// and the web token check (no colour literal outside the token layer).
//
// Proves, in order:
//   1. /office is a page under the Team tab.
//   2. The header leads with working now, run seats and what waits on the Owner.
//   3. Each department is an office with an honest status (working, waiting, Idle, Not hired), plus the
//      shared staff and the building.
//   4. The kill switch shows as a shutter over the floor.
//   5. Every colour the Office uses is a token.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/office';

await probe(NAME, async () => {
  if (!existsSync(join(root, 'packages/web/src/office/OfficePage.tsx')))
    missing('packages/web/src/office/OfficePage.tsx does not exist (row FW-C-223)');
  const mods = join(root, 'packages/web/node_modules');
  const cfgFile = join(tmpDir('office'), 'vitest.config.mjs');
  writeFileSync(
    cfgFile,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/office.spec.tsx')], testTimeout: 30000 },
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
  check(out.status === 0, `the Office checks failed (exit ${out.status}):\n${failed.join('\n') || text.slice(-800)}`);
  check(/Tests\s+4 passed/.test(text), `expected 4 Office checks to pass:\n${text.slice(-400)}`);

  const tokens = spawnSync('node', [join(root, 'packages/web/scripts/check-tokens.mjs')], {
    cwd: join(root, 'packages/web'),
    encoding: 'utf8',
    timeout: 60000,
  });
  check(tokens.status === 0, `the token check failed:\n${(tokens.stdout ?? '') + (tokens.stderr ?? '')}`);
});
