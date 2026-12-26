// Probe for FW-C-253 (less to learn: three Office places, three setup steps, a short fw help):
// `pnpm probe ui/less-to-learn`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: packages/web/src/office/Views.tsx and OfficePage.tsx, packages/web/src/setup/SetupPage.tsx,
// packages/cli/src/main.ts. The web checks are in probes/ui/less-to-learn.spec.tsx (vitest in jsdom against a
// fetch stub standing in for fwd); the CLI checks run the real fw entry point.
//
// The surface this probe expects:
//   Views exports PLACES (Office, To-dos, Team) and TODO_SHAPES (List, Board, Calendar, People); an old
//   ?view=projects opens the floor. SetupPage exports groupsOf(setup), folding the six `fw setup` checks into
//   Connect the AI (machine, sign_ins), Pick a project (project, brief) and Turn on a first flow (flow); the
//   page shows "<done> of 3 steps done." and three steps. `fw help` prints an "everyday:" list of at most ten
//   commands and a pointer to `fw help all`, which prints every command. `fw flow ...` runs `fw supervisor ...`
//   and a bare `fw flow` is `fw supervisor status`.
//
// Proves, in order:
//   1. OfficePage no longer offers a Projects view.
//   2. fw help is short, every line in it is a real command, and fw help all lists them all.
//   3. fw flow answers exactly as fw supervisor status does; an unknown fw flow word is named as typed.
//   4. The component checks pass (3 of them).
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, freshHome, fw, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/less-to-learn';

await probe(NAME, async () => {
  // 1. No Projects view in the Office.
  const office = readFileSync(join(root, 'packages/web/src/office/OfficePage.tsx'), 'utf8');
  check(!/ProjectsPage/.test(office), 'the Office still offers a Projects view (row FW-C-253)');

  // 2. Short help.
  const home = freshHome('less-to-learn');
  const short = fw(['help'], { home });
  if (!/everyday:/.test(short.stdout)) missing('fw help has no short everyday list (row FW-C-253)');
  check(short.status === 0, `fw help exited ${short.status}`);
  const lines = short.stdout.split('\n').filter((l) => l.startsWith('  fw '));
  check(lines.length > 0 && lines.length <= 10, `fw help lists ${lines.length} everyday commands; want 1 to 10`);
  check(/fw help all/.test(short.stdout), 'fw help does not say where the other commands are');
  const all = fw(['help', 'all'], { home });
  check(all.status === 0, `fw help all exited ${all.status}`);
  const allLines = all.stdout.split('\n').filter((l) => l.startsWith('  fw '));
  check(allLines.length > lines.length, 'fw help all does not list more than the everyday list');
  // A command's name is its words up to the first <argument>, [option] or --option.
  const nameOf = (usage) => {
    const words = [];
    for (const w of usage.trim().split(/\s+/)) {
      if (/^[<[-]/.test(w)) break;
      words.push(w);
    }
    return words.join(' ');
  };
  const known = new Set(allLines.map((l) => nameOf(l.trim().split(/\s{2,}/)[0])));
  for (const l of lines) {
    const name = nameOf(l.trim().split(/\s{2,}/)[0])
      .replace(/^fw flow$/, 'fw supervisor status')
      .replace(/^fw flow /, 'fw supervisor ');
    check(known.has(name), `fw help lists "${l.trim()}", which is not a command`);
  }

  // 3. fw flow is fw supervisor.
  const a = fw(['flow', '--json'], { home });
  const b = fw(['supervisor', 'status', '--json'], { home });
  check(
    a.status === b.status && a.stdout === b.stdout,
    `fw flow answered differently from fw supervisor status:\n${a.stdout.slice(0, 200)}\n${b.stdout.slice(0, 200)}`,
  );
  const bad = fw(['flow', 'nope'], { home });
  check(bad.status === 2 && /unknown command: flow nope/.test(bad.stderr), `fw flow nope said: ${bad.stderr.slice(0, 200)}`);

  // 4. The component checks.
  const mods = join(root, 'packages/web/node_modules');
  const cfg = join(tmpDir('less-to-learn'), 'vitest.config.mjs');
  writeFileSync(
    cfg,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/less-to-learn.spec.tsx')], testTimeout: 30000 },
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
    missing('the less-to-learn surface (PLACES, groupsOf) does not exist yet (row FW-C-253)');
  const failed = out.split('\n').filter((l) => /✗|×|FAIL|AssertionError|Error:/.test(l)).slice(0, 8);
  check(r.status === 0, `the less-to-learn checks failed (exit ${r.status}):\n${failed.join('\n') || out.slice(-800)}`);
  check(/Tests\s+3 passed/.test(out), `expected 3 less-to-learn checks to pass:\n${out.slice(-400)}`);
});
