// Probe for FW-C-232 (the CEO turns a direction into changes): `pnpm probe ui/office-ceo`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/office/AddTodo.tsx (checks in probes/ui/office-ceo.spec.tsx, vitest in jsdom against a
// fetch stub answering GET /v1/office and POST /v1/assistant/console, and recording POSTs), hosted/server/console.mjs
// (office mode: the console answers as the team's CEO and may propose office changes, still kept only when
// requests.mjs accepts them), and the web token check.
//
// Proves, in order:
//   1. "<CEO> decides" keeps the to-do with the CEO and asks the CEO: POST /v1/assistant/console with the
//      direction and { office: team }.
//   2. The CEO's answer shows in Leadership with one card per change; nothing changes until Make this change,
//      which sends that card's own request (POST /v1/team/{team}/{role} { ... }); Not now leaves it as it is.
//   3. A direction sent straight to a department does not ask the CEO.
//   4. Every colour is a token.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/office-ceo';

await probe(NAME, async () => {
  if (!/officePrompt/.test(readFileSync(join(root, 'hosted/server/console.mjs'), 'utf8')))
    missing('hosted/server/console.mjs has no office mode (officePrompt, row FW-C-232)');
  const mods = join(root, 'packages/web/node_modules');
  const cfgFile = join(tmpDir('office-ceo'), 'vitest.config.mjs');
  writeFileSync(
    cfgFile,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/office-ceo.spec.tsx')], testTimeout: 30000 },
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
  check(out.status === 0, `the CEO plan checks failed (exit ${out.status}):\n${failed.join('\n') || text.slice(-800)}`);
  check(/Tests\s+3 passed/.test(text), `expected 3 CEO plan checks to pass:\n${text.slice(-400)}`);

  const tokens = spawnSync('node', [join(root, 'packages/web/scripts/check-tokens.mjs')], {
    cwd: join(root, 'packages/web'),
    encoding: 'utf8',
    timeout: 60000,
  });
  check(tokens.status === 0, `the token check failed:\n${(tokens.stdout ?? '') + (tokens.stderr ?? '')}`);
});
