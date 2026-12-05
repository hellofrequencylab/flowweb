// Whole-site Deep water continuity and direct Team access. Existing acceptance remains unchanged.
// probe-timeout-s: 180
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { check, probe, requireFile, root } from '../c0/_lib.mjs';
await probe('ui/site-theme', async () => {
  requireFile('packages/web/test/site-theme.test.tsx', 'direct public entry and honest result regressions');
  requireFile('packages/web/test/writers-block-discard.test.tsx', 'themed discard preserves writing on cancel');
  const result = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', 'test/site-theme.test.tsx', 'test/deep-water-command.test.tsx', 'test/writers-block-discard.test.tsx', '--maxWorkers=1'], { cwd: join(root, 'packages/web'), encoding: 'utf8', timeout: 120000 });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  check(result.status === 0, `site theme and navigation failed:\n${output.slice(-4000)}`);
  check(/Test Files\s+3 passed/.test(output), 'all three continuity suites must execute');
});
