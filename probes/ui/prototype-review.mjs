// Prototype Results feed and Needs you focused review, with retained behavior.
// probe-timeout-s: 180
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { check, probe, requireFile, root } from '../c0/_lib.mjs';
await probe('ui/prototype-review', async () => {
  requireFile('packages/web/test/prototype-results.test.tsx', 'outcome feed and retained telemetry regression');
  requireFile('packages/web/test/prototype-needs-you.test.tsx', 'focused review and retained queue behavior');
  const result = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', 'test/prototype-results.test.tsx', 'test/prototype-needs-you.test.tsx', 'test/deep-water-command.test.tsx', 'test/site-theme.test.tsx', '--maxWorkers=1'], { cwd: join(root, 'packages/web'), encoding: 'utf8', timeout: 120000 });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  check(result.status === 0, `prototype composition or retained behavior failed:\n${output.slice(-5000)}`);
  check(/Test Files\s+4 passed/.test(output), 'all four behavior and navigation suites must execute');
});
