// Probe for FW-C-207 (the Your site page shows the store's newest product and price changes):
// `pnpm probe ui/site-store-changes`.
// probe-timeout-s: 240
// Tier 0.
// Surface: packages/web/src/site/StoreChanges.tsx (StoreChanges), shown by SitePage for each site's
// catalog_changes. The checks are in probes/ui/site-store-changes.spec.tsx, run with vitest in jsdom; that
// file describes the surface they expect.
//
// Proves, in order:
//   1. StoreChanges exists and the Your site page shows it.
//   2. The page checks pass (4 of them).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/site-store-changes';

await probe(NAME, async () => {
  const file = join(root, 'packages/web/src/site/StoreChanges.tsx');
  if (!existsSync(file) || !/export\s+function\s+StoreChanges\b/.test(readFileSync(file, 'utf8')))
    missing('packages/web/src/site/StoreChanges.tsx does not export StoreChanges (row FW-C-207)');
  check(/<StoreChanges\b[^>]*catalog_changes/.test(readFileSync(join(root, 'packages/web/src/site/SitePage.tsx'), 'utf8')), 'the Your site page does not show StoreChanges for a site');

  const mods = join(root, 'packages/web/node_modules');
  const cfg = join(tmpDir('site-store-changes'), 'vitest.config.mjs');
  writeFileSync(
    cfg,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: {
        environment: 'jsdom',
        environmentOptions: { jsdom: { url: 'https://flowweb.example/' } },
        include: [join(root, 'probes/ui/site-store-changes.spec.tsx')],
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
  check(v.status === 0, `the store changes checks failed (exit ${v.status}):\n${failed.join('\n') || out.slice(-800)}`);
  check(/Tests\s+4 passed/.test(out), `expected 4 store changes checks to pass:\n${out.slice(-400)}`);
});
