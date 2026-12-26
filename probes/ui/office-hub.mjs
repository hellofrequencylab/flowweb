// Probe for FW-C-227 (the Office is the hub and holds the team): `pnpm probe ui/office-hub`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/office/OfficePage.tsx, Views.tsx, shell/Nav.tsx (its checks are in
// probes/ui/office-hub.spec.tsx, vitest in jsdom against a fetch stub), and the web token check.
//
// Proves, in order:
//   1. The main navigation has Office (to /office) where Team was, and it is the current tab on /office and /team.
//   2. /team opens the Office on its Team view (the roster), and the address becomes /office.
//   3. The Office has three places: Office, To-dos and Team (FW-C-253; Projects lives under More).
//   4. When the machine has not sent the office yet (not_found), the page says it is waiting, not an error.
//   5. Every colour is a token.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/office-hub';

await probe(NAME, async () => {
  if (!existsSync(join(root, 'packages/web/src/office/Views.tsx')) || !readFileSync(join(root, 'packages/web/src/office/Views.tsx'), 'utf8').includes("key: 'team'"))
    missing('packages/web/src/office/Views.tsx has no Team view (row FW-C-227)');
  const mods = join(root, 'packages/web/node_modules');
  const cfgFile = join(tmpDir('office-hub'), 'vitest.config.mjs');
  writeFileSync(
    cfgFile,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/office-hub.spec.tsx')], testTimeout: 30000 },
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
  check(out.status === 0, `the hub checks failed (exit ${out.status}):\n${failed.join('\n') || text.slice(-800)}`);
  check(/Tests\s+4 passed/.test(text), `expected 4 hub checks to pass:\n${text.slice(-400)}`);

  const tokens = spawnSync('node', [join(root, 'packages/web/scripts/check-tokens.mjs')], {
    cwd: join(root, 'packages/web'),
    encoding: 'utf8',
    timeout: 60000,
  });
  check(tokens.status === 0, `the token check failed:\n${(tokens.stdout ?? '') + (tokens.stderr ?? '')}`);
});
