// Probe for FW-C-230 (seats in Shared Staff, with apps): `pnpm probe ui/office-staff`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/office/Department.tsx, OfficePage.tsx, Views.tsx and parts.tsx (checks in
// probes/ui/office-staff.spec.tsx, vitest in jsdom against a fetch stub answering GET /v1/office and recording
// POSTs), and the web token check. fwd keeps where a seat sits and its apps in settings('office_seat_info')
// (packages/daemon/src/office/seats.ts setSeatInfo) and lists Shared Staff seats as building.staff.
//
// Proves, in order:
//   1. Shared Staff shows the seats the Owner added there, opens like a department, and lists their to-dos.
//   2. A seat is added to Shared Staff in one write: POST /v1/team/{team}/{id} { title, enabled, reports_to,
//      seat: { room: 'staff' } }; a seat's apps are one write: { seat: { apps: ['writers-block'] } }.
//   3. People shows a Shared Staff seat with its room.
//   4. Every colour is a token.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/office-staff';

await probe(NAME, async () => {
  if (!/setSeatInfo/.test(readFileSync(join(root, 'packages/daemon/src/office/seats.ts'), 'utf8')))
    missing('packages/daemon/src/office/seats.ts has no setSeatInfo (row FW-C-230)');
  const mods = join(root, 'packages/web/node_modules');
  const cfgFile = join(tmpDir('office-staff'), 'vitest.config.mjs');
  writeFileSync(
    cfgFile,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/office-staff.spec.tsx')], testTimeout: 30000 },
    }).replace(/}$/, '')}, resolve: { alias: [
      { find: /^react(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react`)} + '$1' },
      { find: /^react-dom(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react-dom`)} + '$1' },
      { find: '@testing-library/react', replacement: ${JSON.stringify(`${mods}/@testing-library/react`)} },
    ] } };\n`,
  );
  const out = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', '--config', cfgFile], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
  });
  const text = `${out.stdout ?? ''}${out.stderr ?? ''}`;
  const failed = text.split('\n').filter((l) => /✗|×|FAIL|AssertionError|Error:/.test(l)).slice(0, 8);
  check(out.status === 0, `the Shared Staff checks failed (exit ${out.status}):\n${failed.join('\n') || text.slice(-800)}`);
  check(/Tests\s+3 passed/.test(text), `expected 3 Shared Staff checks to pass:\n${text.slice(-400)}`);

  const tokens = spawnSync('node', [join(root, 'packages/web/scripts/check-tokens.mjs')], {
    cwd: join(root, 'packages/web'),
    encoding: 'utf8',
    timeout: 60000,
  });
  check(tokens.status === 0, `the token check failed:\n${(tokens.stdout ?? '') + (tokens.stderr ?? '')}`);
});
