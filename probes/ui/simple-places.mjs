// Probe for FW-C-251 (four clear places, as on a customer's Your site page): `pnpm probe ui/simple-places`.
// probe-timeout-s: 180
// Tier 0.
// Surfaces: packages/web/src/shell/Nav.tsx (TopNav, MorePage), packages/web/src/flows/FlowsHome.tsx (homeLine),
// packages/web/src/settings/SettingsPage.tsx and packages/web/src/shell/Layout.tsx. Its checks are in
// probes/ui/simple-places.spec.tsx, run with vitest in jsdom against a fetch stub standing in for fwd.
//
// The surface this probe expects:
//   homeLine(supervisor, draftCounts, openCards) is Home's one status line: null until fwd answers;
//   "Everything is stopped." with the kill switch; "Your flows are paused." when paused; "<n> flow(s)
//   need(s) a fix." when a flow is held by a problem gate; else "<n> flow(s) on." and either "Nothing needs
//   you." or "<n> thing(s) wait(s) for you." counting ready drafts and open decisions. FlowsHome uses it as
//   its title. MorePage links exactly /site, /hood, /setup and /settings, and the top nav links none of
//   them nor /runs. SettingsPage opens with a nav named "Settings sections" linking, in order, Safety,
//   This browser, AI and voice, Connections and Look, each to an element on the page, the Kill switch
//   heading before the AI band. Layout shows the runs page under the hood (hood(<RunsPage />)).
//
// Proves, in order:
//   1. Layout shows runs under the hood and FlowsHome titles itself with homeLine.
//   2. The component checks pass (3 of them).
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/simple-places';

await probe(NAME, async () => {
  // 1. Runs live under the hood; Home titles itself with its status line.
  const layout = readFileSync(join(root, 'packages/web/src/shell/Layout.tsx'), 'utf8');
  check(/hood\(<RunsPage \/>\)/.test(layout), 'Layout does not show the runs page under the hood (row FW-C-251)');
  const home = readFileSync(join(root, 'packages/web/src/flows/FlowsHome.tsx'), 'utf8');
  if (!/export function homeLine\(/.test(home)) missing('FlowsHome has no homeLine status line (row FW-C-251)');
  check(/title=\{homeLine\(/.test(home), 'FlowsHome does not title itself with homeLine');

  // 2. The component checks.
  const mods = join(root, 'packages/web/node_modules');
  const cfg = join(tmpDir('simple-places'), 'vitest.config.mjs');
  writeFileSync(
    cfg,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/simple-places.spec.tsx')], testTimeout: 30000 },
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
  if (/Failed to resolve import|Cannot find module|does not provide an export named/.test(out))
    missing('the four places surface (homeLine, the Settings bands) does not exist yet (row FW-C-251)');
  const failed = out.split('\n').filter((l) => /✗|×|FAIL|AssertionError|Error:/.test(l)).slice(0, 8);
  check(r.status === 0, `the four places checks failed (exit ${r.status}):\n${failed.join('\n') || out.slice(-800)}`);
  check(/Tests\s+3 passed/.test(out), `expected 3 four places checks to pass:\n${out.slice(-400)}`);
});
