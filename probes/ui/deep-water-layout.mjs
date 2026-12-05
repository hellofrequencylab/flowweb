// Selected Deep water page composition, browser appearance migration and working command navigation.
// probe-timeout-s: 180
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, probe, requireFile, root } from '../c0/_lib.mjs';

await probe('ui/deep-water-layout', async () => {
  requireFile('packages/web/src/shell/CommandMenu.tsx', 'working command navigation from the selected design');
  const home = readFileSync(join(root, 'packages/web/src/flows/FlowsHome.tsx'), 'utf8');
  check(!home.includes('function SupervisorMap('), 'the overlapping radial hub must be replaced by the reference ring overview');
  const result = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run',
    'test/deep-water-prefs.test.tsx', 'test/deep-water-overview.test.tsx', 'test/deep-water-command.test.tsx',
    '--maxWorkers=1',
  ], { cwd: join(root, 'packages/web'), encoding: 'utf8', timeout: 120000 });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  check(result.status === 0, `reference layout, filter, command and appearance checks failed:\n${output.slice(-4000)}`);
  check(/Test Files\s+3 passed/.test(output), 'all three reference-regression suites must execute');
});
