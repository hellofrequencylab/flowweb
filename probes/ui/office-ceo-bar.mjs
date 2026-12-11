// Probe for FW-C-238 (the CEO's controls on the Leadership bar; the Office shows business offices only):
// `pnpm probe ui/office-ceo-bar`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/office/CeoBar.tsx and OfficePage.tsx (checks in probes/ui/office-ceo-bar.spec.tsx,
// vitest in jsdom against a fetch stub answering GET /v1/office and recording POSTs), and the web token check.
//
// Proves, in order:
//   1. The Leadership bar has Hand out work; it opens in place and hands out work in one write.
//   2. The Leadership bar has Morning brief; it opens in place and starts the brief.
//   3. A CEO seat a person holds says why both are off, and gives the seat back to AI in one press.
//   4. With a business office present, the Office shows business offices only, not the Owner's main team.
//   5. Every colour is a token.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/office-ceo-bar';

await probe(NAME, async () => {
  if (!existsSync(join(root, 'packages/web/src/office/CeoBar.tsx')))
    missing('packages/web/src/office/CeoBar.tsx does not exist');
  const mods = join(root, 'packages/web/node_modules');
  const cfgFile = join(tmpDir('office-ceo-bar'), 'vitest.config.mjs');
  writeFileSync(
    cfgFile,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/office-ceo-bar.spec.tsx')], testTimeout: 30000 },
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
  check(out.status === 0, `the Leadership bar checks failed (exit ${out.status}):\n${failed.join('\n') || text.slice(-800)}`);
  check(/Tests\s+4 passed/.test(text), `expected 4 Leadership bar checks to pass:\n${text.slice(-400)}`);

  const tokens = spawnSync('node', [join(root, 'packages/web/scripts/check-tokens.mjs')], {
    cwd: join(root, 'packages/web'),
    encoding: 'utf8',
    timeout: 60000,
  });
  check(tokens.status === 0, `the token check failed:\n${(tokens.stdout ?? '') + (tokens.stderr ?? '')}`);
});
