// Hosted Writers Block acceptance through UI, actual API handlers, and database role checks.
// probe-timeout-s: 180
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { check, probe, requireFile, root } from '../c0/_lib.mjs';

await probe('ui/writers-block', async () => {
  requireFile('packages/web/src/apps/WritersBlock.tsx', 'private writing app');
  const backend = spawnSync(process.execPath, ['--test',
    'hosted/server/writers-block.test.mjs', 'hosted/server/writing-coach.test.mjs',
    'hosted/server/writing-coach-model.test.mjs', 'hosted/test/writers-block-db.test.mjs',
  ], { cwd: root, encoding: 'utf8', timeout: 90000 });
  check(backend.status === 0, `hosted role, conflict and export checks failed:\n${backend.stdout}\n${backend.stderr}`);
  const web = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run',
    'test/apps-catalog.test.tsx', 'test/writers-block.test.tsx', 'test/writers-block-console.test.ts',
  ], { cwd: join(root, 'packages/web'), encoding: 'utf8', timeout: 90000 });
  check(web.status === 0, `catalog and editor checks failed:\n${web.stdout}\n${web.stderr}`);
});
