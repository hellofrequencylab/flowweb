// Probe for FW-C-190 (a client's people see their playground, previews and releases on flowweb.app, and the
// page asks an owner or admin for an authenticator code before it sends an approval): `pnpm probe ui/site-page`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/site/SitePage.tsx (SitePage), packages/web/src/site/can.ts, hosted/auth.ts
// (totpFactors, stepUp) and api/client.ts (clientSites). The checks are in probes/ui/site-page.spec.tsx, run
// with vitest in jsdom against a fetch stub standing in for the hosted /v1 and the auth server; that file
// describes the surface they expect.
//
// Proves, in order:
//   1. SitePage exists, and /site is an address the shell knows.
//   2. The page's role table agrees with the server's (hosted/server/sites.mjs, row FW-C-182).
//   3. The page checks pass (5 of them).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/site-page';

await probe(NAME, async () => {
  // 1. The page exists.
  const file = join(root, 'packages/web/src/site/SitePage.tsx');
  if (!existsSync(file) || !/export\s+function\s+SitePage\b/.test(readFileSync(file, 'utf8')))
    missing('packages/web/src/site/SitePage.tsx does not export SitePage (row FW-C-190)');
  if (!existsSync(join(root, 'hosted/server/sites.mjs'))) missing('hosted/server/sites.mjs is not on this branch yet (row FW-C-182)');
  check(/'\/site': 'site'/.test(readFileSync(join(root, 'packages/web/src/shell/routes.ts'), 'utf8')), '/site is not an address in shell/routes.ts');

  // 2. One role table.
  const server = await import(pathToFileURL(join(root, 'hosted/server/sites.mjs')).href);
  const web = await import(pathToFileURL(join(root, 'packages/web/src/site/can.ts')).href);
  for (const action of Object.keys(server.SITE_ACTIONS))
    for (const role of ['owner', 'admin', 'helper', 'viewer', 'stranger'])
      check(web.siteCan(role, action) === server.siteCan(role, action), `${role} / ${action}: the page says ${web.siteCan(role, action)}, the server ${server.siteCan(role, action)}`);

  // 3. The page checks.
  const mods = join(root, 'packages/web/node_modules');
  const cfg = join(tmpDir('site-page'), 'vitest.config.mjs');
  writeFileSync(
    cfg,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: {
        environment: 'jsdom',
        environmentOptions: { jsdom: { url: 'https://flowweb.example/' } },
        include: [join(root, 'probes/ui/site-page.spec.tsx')],
        testTimeout: 30000,
      },
    }).replace(/}$/, '')}, resolve: { alias: [
      { find: /^react(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react`)} + '$1' },
      { find: /^react-dom(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react-dom`)} + '$1' },
      { find: '@testing-library/react', replacement: ${JSON.stringify(`${mods}/@testing-library/react`)} },
    ] } };\n`,
  );
  const v = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', '--config', cfg], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180000,
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
  });
  const out = `${v.stdout ?? ''}${v.stderr ?? ''}`;
  const failed = out.split('\n').filter((l) => /✗|×|FAIL|AssertionError|Error:/.test(l)).slice(0, 8);
  check(v.status === 0, `the Site page checks failed (exit ${v.status}):\n${failed.join('\n') || out.slice(-800)}`);
  check(/Tests\s+5 passed/.test(out), `expected 5 Site page checks to pass:\n${out.slice(-400)}`);
});
