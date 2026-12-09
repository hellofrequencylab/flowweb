// Probe for FW-C-229 (the rest of the Office design): `pnpm probe ui/office-seats`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/office/Department.tsx, OfficePage.tsx, AddTodo.tsx, Views.tsx and parts.tsx (checks in
// probes/ui/office-seats.spec.tsx, vitest in jsdom against a fetch stub answering GET /v1/office and recording
// POSTs), and the web token check. fwd keeps who holds a seat in settings('office_seats')
// (packages/daemon/src/office/seats.ts) and the CEO's to-dos as ceo_items.
//
// Proves, in order:
//   1. A seat says who holds it (AI, In person, Remote, Firm) and changing it is one write:
//      POST /v1/team/{team}/{role} { holder }, with the note that it never changes the job.
//   2. Leadership's box can leave a to-do with the CEO ("<CEO> decides"); Leadership opens with the CEO's to-dos.
//   3. Edit office puts Hire on each office that is not hired; Hire is POST /v1/team/{team}/{chief} { enabled: true }.
//   4. People shows who holds each seat, the CEO included.
//   5. Every colour is a token.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/office-seats';

await probe(NAME, async () => {
  if (!existsSync(join(root, 'packages/daemon/src/office/seats.ts')))
    missing('packages/daemon/src/office/seats.ts does not exist (row FW-C-229)');
  const mods = join(root, 'packages/web/node_modules');
  const cfgFile = join(tmpDir('office-seats'), 'vitest.config.mjs');
  writeFileSync(
    cfgFile,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/office-seats.spec.tsx')], testTimeout: 30000 },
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
  check(out.status === 0, `the seat checks failed (exit ${out.status}):\n${failed.join('\n') || text.slice(-800)}`);
  check(/Tests\s+4 passed/.test(text), `expected 4 seat checks to pass:\n${text.slice(-400)}`);

  const tokens = spawnSync('node', [join(root, 'packages/web/scripts/check-tokens.mjs')], {
    cwd: join(root, 'packages/web'),
    encoding: 'utf8',
    timeout: 60000,
  });
  check(tokens.status === 0, `the token check failed:\n${(tokens.stdout ?? '') + (tokens.stderr ?? '')}`);
});
