// Probe for FW-C-228 (to-dos in the Office): `pnpm probe ui/office-todos`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/office/AddTodo.tsx, Department.tsx, Views.tsx and OfficePage.tsx (checks in
// probes/ui/office-todos.spec.tsx, vitest in jsdom against a fetch stub answering GET /v1/office and recording
// POSTs), and the web token check. fwd stores to-dos in settings('office_tasks') (packages/daemon/src/office/tasks.ts).
//
// Proves, in order:
//   1. The List view adds a to-do for a hired department: POST /v1/team/{team}/{lead} { task: { name, due } }.
//   2. Leadership's direction box sends what to do to the chosen department's lead the same way.
//   3. A to-do opens in its department with Held by, Due, Mark done and Remove, each one write to fwd; no dial,
//      no Run now (a to-do never runs anything).
//   4. A to-do due this week sits on its day in the Calendar.
//   5. Every colour is a token.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/office-todos';

await probe(NAME, async () => {
  if (!existsSync(join(root, 'packages/web/src/office/AddTodo.tsx')))
    missing('packages/web/src/office/AddTodo.tsx does not exist (row FW-C-228)');
  const mods = join(root, 'packages/web/node_modules');
  const cfgFile = join(tmpDir('office-todos'), 'vitest.config.mjs');
  writeFileSync(
    cfgFile,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/office-todos.spec.tsx')], testTimeout: 30000 },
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
  check(out.status === 0, `the to-do checks failed (exit ${out.status}):\n${failed.join('\n') || text.slice(-800)}`);
  check(/Tests\s+4 passed/.test(text), `expected 4 to-do checks to pass:\n${text.slice(-400)}`);

  const tokens = spawnSync('node', [join(root, 'packages/web/scripts/check-tokens.mjs')], {
    cwd: join(root, 'packages/web'),
    encoding: 'utf8',
    timeout: 60000,
  });
  check(tokens.status === 0, `the token check failed:\n${(tokens.stdout ?? '') + (tokens.stderr ?? '')}`);
});
