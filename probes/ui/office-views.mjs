// Probe for FW-C-225 (the Office's other views): `pnpm probe ui/office-views`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/office/Views.tsx through OfficePage.tsx (its checks are in
// probes/ui/office-views.spec.tsx, vitest in jsdom against a fetch stub answering GET /v1/office), and the
// web token check.
//
// Proves, in order:
//   1. The Office has a view switch (Office, To-dos, Team) and To-dos shows as List, Board, Calendar or People; List groups every item by state
//      and tapping a row opens its department with that item's panel.
//   2. Board shows Up next, In progress, Waiting on you and Done today across the whole business.
//   3. Calendar lays out the week with today marked, puts each flow's schedule on its days (weekdays only
//      Monday to Friday) and lists the rest under No time set.
//   4. People shows each hired seat with how much it holds; tapping one opens its department on that seat.
//   5. Every colour is a token.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/office-views';

await probe(NAME, async () => {
  if (!existsSync(join(root, 'packages/web/src/office/Views.tsx')))
    missing('packages/web/src/office/Views.tsx does not exist (row FW-C-225)');
  const mods = join(root, 'packages/web/node_modules');
  const cfgFile = join(tmpDir('office-views'), 'vitest.config.mjs');
  writeFileSync(
    cfgFile,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/office-views.spec.tsx')], testTimeout: 30000 },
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
  check(out.status === 0, `the view checks failed (exit ${out.status}):\n${failed.join('\n') || text.slice(-800)}`);
  check(/Tests\s+4 passed/.test(text), `expected 4 view checks to pass:\n${text.slice(-400)}`);

  const tokens = spawnSync('node', [join(root, 'packages/web/scripts/check-tokens.mjs')], {
    cwd: join(root, 'packages/web'),
    encoding: 'utf8',
    timeout: 60000,
  });
  check(tokens.status === 0, `the token check failed:\n${(tokens.stdout ?? '') + (tokens.stderr ?? '')}`);
});
