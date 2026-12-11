// Probe for FW-C-242 (a seat's personality in its Office panel): `pnpm probe ui/office-persona-card`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/office/PersonaCard.tsx and Department.tsx (checks in
// probes/ui/office-persona-card.spec.tsx, vitest in jsdom against a fetch stub answering GET /v1/office), and the
// web token check.
//
// Proves, in order:
//   1. A hired seat with a personality shows its archetype, dial, a three-line preview that carries its catchphrase
//      and pet peeve, and what the Owner told it at hire.
//   2. A hired seat with none says it is not onboarded yet.
//   3. A seat that is not hired shows no personality card.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/office-persona-card';

await probe(NAME, async () => {
  if (!existsSync(join(root, 'packages/web/src/office/PersonaCard.tsx')))
    missing('packages/web/src/office/PersonaCard.tsx does not exist');
  const mods = join(root, 'packages/web/node_modules');
  const cfgFile = join(tmpDir('office-persona-card'), 'vitest.config.mjs');
  writeFileSync(
    cfgFile,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/office-persona-card.spec.tsx')], testTimeout: 30000 },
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
  check(out.status === 0, `the personality card checks failed (exit ${out.status}):\n${failed.join('\n') || text.slice(-800)}`);
  check(/Tests\s+3 passed/.test(text), `expected 3 personality card checks to pass:\n${text.slice(-400)}`);

  const tokens = spawnSync('node', [join(root, 'packages/web/scripts/check-tokens.mjs')], {
    cwd: join(root, 'packages/web'),
    encoding: 'utf8',
    timeout: 60000,
  });
  check(tokens.status === 0, `the token check failed:\n${(tokens.stdout ?? '') + (tokens.stderr ?? '')}`);
});
