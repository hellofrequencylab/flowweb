// Probe for FW-C-269 (the console conversation leaves with its login): `pnpm probe security/aikido-console-history`.
// probe-timeout-s: 180
// Tier 0.
// Surfaces: packages/web/src/hosted/auth.ts (consumeRedirect, renewAfterRejection, signInWithPassword,
// chooseAccount), packages/web/src/api/client.ts (signOut), packages/web/src/console/console-model.ts (saveTurns)
// and packages/web/src/console/Console.tsx (Console). The checks are in aikido-console-history.spec.tsx, run
// with vitest in jsdom as aikido-web-client does. Aikido 1579651772, retest of 2026-12-29.
// Proves: what the console kept for this tab is gone whenever its login is, not only on a sign-out here:
//   1. a sign-out in another tab, seen when this tab next renews;
//   2. a session the server will not renew;
//   3. another login signing in on this tab;
//   4. a switch of business, which re-renders the open console with that business's conversation;
//   5. a sign-out of a local (paired) browser.
import { spawnSync } from 'node:child_process';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'security/aikido-console-history';

await probe(NAME, async () => {
  const mods = join(root, 'packages/web/node_modules');
  const cfg = join(realpathSync(tmpDir('aikido-console-history')), 'vitest.config.mjs');
  writeFileSync(
    cfg,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: {
        environment: 'jsdom',
        environmentOptions: { jsdom: { url: 'https://flowweb.example/' } },
        include: [join(root, 'probes/security/aikido-console-history.spec.tsx')],
        testTimeout: 30000,
      },
    }).replace(/}$/, '')}, resolve: { alias: [
      { find: /^react(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react`)} + '$1' },
      { find: /^react-dom(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react-dom`)} + '$1' },
      { find: '@testing-library/react', replacement: ${JSON.stringify(`${mods}/@testing-library/react`)} },
    ] } };\n`,
  );
  const r = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', '--config', cfg], {
    cwd: root,
    encoding: 'utf8',
    timeout: 150000,
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
  });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const failed = out.split('\n').filter((l) => /✗|×|FAIL|AssertionError|Error:/.test(l)).slice(0, 10);
  check(r.status === 0, `the web client checks failed (exit ${r.status}):\n${failed.join('\n') || out.slice(-800)}`);
  check(/Tests\s+5 passed/.test(out), `expected 5 console history checks to pass:\n${out.slice(-400)}`);
});
