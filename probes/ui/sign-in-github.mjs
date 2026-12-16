// Probe for FW-C-247 (sign in to flowweb.app with GitHub): `pnpm probe ui/sign-in-github`.
// probe-timeout-s: 180
// Tier 0.
// Surface: packages/web/src/hosted/auth.ts and the sign-in card in packages/web/src/home/HomePage.tsx. The
// checks are in probes/ui/sign-in-github.spec.tsx, run with vitest in jsdom with the auth module loaded fresh
// under VITE_FW_HOSTED=1 and a fake Supabase URL and key, and the card rendered with the auth module stood in.
//
// The surface this probe expects:
//   githubSignIn                          true only when VITE_FW_AUTH_GITHUB is on; authMethods unchanged
//   githubUrl() / signInWithGitHub()      /auth/v1/authorize?provider=github&redirect_to=<site>/
//   a cancelled sign-in                   one of our own sentences, naming neither Google nor the link's text
//   "Continue with GitHub" on the card    shown only when githubSignIn is on; it calls signInWithGitHub()
//
// Proves: the component checks pass (4 of them).
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/sign-in-github';

await probe(NAME, async () => {
  const src = readFileSync(join(root, 'packages/web/src/hosted/auth.ts'), 'utf8');
  if (!/export\s+(async\s+)?function\s+signInWithGitHub\b/.test(src))
    missing('packages/web/src/hosted/auth.ts does not export signInWithGitHub (row FW-C-247)');

  const mods = join(root, 'packages/web/node_modules');
  const cfg = join(tmpDir('sign-in-github'), 'vitest.config.mjs');
  writeFileSync(
    cfg,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: {
        environment: 'jsdom',
        environmentOptions: { jsdom: { url: 'https://flowweb.example/' } },
        include: [join(root, 'probes/ui/sign-in-github.spec.tsx')],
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
    timeout: 120000,
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
  });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const failed = out.split('\n').filter((l) => /✗|×|FAIL|AssertionError|Error:/.test(l)).slice(0, 8);
  check(r.status === 0, `the GitHub sign-in checks failed (exit ${r.status}):\n${failed.join('\n') || out.slice(-800)}`);
  check(/Tests\s+4 passed/.test(out), `expected 4 GitHub sign-in checks to pass:\n${out.slice(-400)}`);
});
