// Probe for FW-C-258 (the web app's Aikido findings stay fixed): `pnpm probe security/aikido-web-client`.
// probe-timeout-s: 180
// Tier 0.
// Surfaces: packages/web/src/shell/router.tsx (match), packages/web/src/home/firstRun.tsx (inviteFromPath),
// packages/web/src/hosted/auth.ts (consumeRedirect, signInWithPassword, signOut, chooseAccount),
// packages/web/src/console/console-model.ts (flowOf, loadTurns, saveTurns) and
// packages/web/src/console/Console.tsx (ProposalCard). The checks are in aikido-web-client.spec.tsx, run with
// vitest in jsdom as probes/ui/sign-in-methods.mjs does.
// Proves, in order:
//   1. A malformed escape in a flow path, an invite link or the console's flow path matches nothing and never
//      throws out of render (Aikido 1579651680, 1579651694).
//   2. A landed sign-in link for another login does not replace the session signed in here, and a link this
//      browser did not ask for must be confirmed ("Continue as ...?") before it opens (1579651752).
//   3. A wrong password and an unconfirmed email get the same sentence (1579651781).
//   4. The console's saved conversation belongs to one login and one business, and sign-out clears it
//      (1579651772).
//   5. A proposal card shows the method and path it sends, not only the model's summary (1579651742).
import { spawnSync } from 'node:child_process';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'security/aikido-web-client';

await probe(NAME, async () => {
  const mods = join(root, 'packages/web/node_modules');
  const cfg = join(realpathSync(tmpDir('aikido-web-client')), 'vitest.config.mjs');
  writeFileSync(
    cfg,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: {
        environment: 'jsdom',
        environmentOptions: { jsdom: { url: 'https://flowweb.example/' } },
        include: [join(root, 'probes/security/aikido-web-client.spec.tsx')],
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
  check(/Tests\s+6 passed/.test(out), `expected 6 web client checks to pass:\n${out.slice(-400)}`);
});
