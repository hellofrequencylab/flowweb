// Probe for FW-C-243 (hire a seat through a short interview that crafts its personality): `pnpm probe ui/office-hire`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/office/Hire.tsx, OfficePage.tsx and Department.tsx (checks in
// probes/ui/office-hire.spec.tsx, vitest in jsdom against a fetch stub answering GET /v1/office and recording
// POSTs), and the web token check.
//
// Proves, in order:
//   1. New hire is on the floor without Edit office. It walks seat, the job (three questions), name (Shuffle offers
//      three names not on the team; a real public figure is refused), personality (12 archetypes, the dial, a live
//      preview that carries the catchphrase and pet peeve) and a first-day brief; Hire sends enabled, the name, the
//      persona with hired, and a first-day to-do that runs, in that order.
//   2. A new Shared Staff seat is created, named and given its persona in the same hire.
//   3. A hired seat's panel shows its personality and preview; Re-craft saves only the persona (no hire, no to-do).
//   4. A seat with no personality offers Onboard; a seat not hired offers Hire with an interview, which skips the
//      seat step.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/office-hire';

await probe(NAME, async () => {
  if (!existsSync(join(root, 'packages/web/src/office/Hire.tsx')))
    missing('packages/web/src/office/Hire.tsx does not exist');
  const mods = join(root, 'packages/web/node_modules');
  const cfgFile = join(tmpDir('office-hire'), 'vitest.config.mjs');
  writeFileSync(
    cfgFile,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/office-hire.spec.tsx')], testTimeout: 30000 },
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
  check(out.status === 0, `the hire checks failed (exit ${out.status}):\n${failed.join('\n') || text.slice(-800)}`);
  check(/Tests\s+4 passed/.test(text), `expected 4 hire checks to pass:\n${text.slice(-400)}`);

  const tokens = spawnSync('node', [join(root, 'packages/web/scripts/check-tokens.mjs')], {
    cwd: join(root, 'packages/web'),
    encoding: 'utf8',
    timeout: 60000,
  });
  check(tokens.status === 0, `the token check failed:\n${(tokens.stdout ?? '') + (tokens.stderr ?? '')}`);
});
