// Probe for FW-C-282 (flowweb.app counts its visits, so the web department has a traffic source):
// `pnpm probe ui/hosted-visits`.
// probe-timeout-s: 180
// Tier 0.
// Surfaces: packages/web/src/hosted/visits.ts, packages/web/src/main.tsx and packages/web/src/legal/Legal.tsx.
// The checks are in probes/ui/hosted-visits.spec.tsx, run with vitest in jsdom.
//
// The surface this probe expects:
//   visits.ts exports VISITS_SCRIPT (a same-origin path), visitUrl(href) and startVisits(doc, hosted).
//   startVisits adds the script once on the hosted site and never in the local UI, and queues a beforeSend
//   hook (window.va('beforeSend', fn)) that drops query strings and collapses /c/, /invite/ and /auth/ paths.
//   main.tsx calls startVisits(). The privacy page names Vercel Web Analytics and says it uses no cookies.
//   No new dependency: packages/web/package.json does not list @vercel/analytics.
//
// Proves, in order:
//   1. visits.ts exists, main.tsx starts it, and no package was added.
//   2. The component checks pass (4 of them).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/hosted-visits';

await probe(NAME, async () => {
  if (!existsSync(join(root, 'packages/web/src/hosted/visits.ts')))
    missing('packages/web/src/hosted/visits.ts does not exist (row FW-C-282)');
  const main = readFileSync(join(root, 'packages/web/src/main.tsx'), 'utf8');
  check(/startVisits\(\)/.test(main), 'packages/web/src/main.tsx does not call startVisits()');
  const pkg = readFileSync(join(root, 'packages/web/package.json'), 'utf8');
  check(!/@vercel\/analytics/.test(pkg), 'a package was added for visit counts; the script is served by Vercel itself');

  const mods = join(root, 'packages/web/node_modules');
  const cfg = join(tmpDir('hosted-visits'), 'vitest.config.mjs');
  writeFileSync(
    cfg,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/hosted-visits.spec.tsx')], testTimeout: 30000 },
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
  check(r.status === 0, `the visit-count checks failed (exit ${r.status}):\n${failed.join('\n') || out.slice(-800)}`);
  check(/Tests\s+4 passed/.test(out), `expected 4 visit-count checks to pass:\n${out.slice(-400)}`);
});
