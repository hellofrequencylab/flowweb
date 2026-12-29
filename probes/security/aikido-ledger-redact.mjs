// Probe security/aikido-ledger-redact (FW-C-264). Aikido AI code audit, 2026-12-28.
// Surfaces: `fw ledger retest <ID> --json` in a fixture project, and redactSecrets / hasSecretShape
// from packages/eventlog/src/index.ts.
// Acceptance:
//   - 1579651673: a premise re-test on a checkout with an uncommitted change is refused and the row
//     does not move, so no result is recorded against a commit it did not run on
//   - 1579651682: the event log redacts the GitHub token kinds gho_, ghu_, ghs_ and ghr_, AWS
//     temporary keys (ASIA) and Slack xoxa- / xoxs- tokens, and hasSecretShape sees them
// Token-shaped strings are built at run time so the probe itself holds none.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  check,
  fixtureRow,
  fw,
  fwJson,
  openDbReadonly,
  pipelineEnv,
  pipelineHome,
  probe,
  projectFromFiles,
  requireExport,
  rowFile,
  rowStatusOf,
} from '../c0/_lib.mjs';

await probe('security/aikido-ledger-redact', async () => {
  const proj = projectFromFiles({
    'probes/fails.mjs': 'process.exit(1);\n',
    ...rowFile(fixtureRow('FW-C-931', { probe: 'node probes/fails.mjs' })),
  });
  const home = pipelineHome('dirty-premise');
  const o = { home, cwd: proj.work, env: pipelineEnv(), timeoutMs: 120000 };
  const sync = fw(['ledger', 'sync', '--json'], o);
  check(sync.status === 0, `fw ledger sync exited ${sync.status}: ${sync.stdout.slice(0, 200)}`);
  // The committed probe fails (the premise holds); the uncommitted edit makes it pass.
  writeFileSync(join(proj.work, 'probes/fails.mjs'), 'process.exit(0);\n');
  const r = fwJson(['ledger', 'retest', 'FW-C-931'], o);
  check(r.status !== 0, `a re-test on a dirty checkout was accepted: ${JSON.stringify(r.json).slice(0, 200)}`);
  check(/DIRTY_WORKTREE|uncommitted/.test(`${r.stdout}${r.stderr}${JSON.stringify(r.json)}`), 'the refusal does not say the checkout has uncommitted changes');
  const db = await openDbReadonly(home);
  const status = rowStatusOf(db, 'FW-C-931');
  check(status === 'open', `the row moved to ${status} on a result from a dirty checkout, want open`);

  const redactSecrets = await requireExport('eventlog', 'redactSecrets', 'FW-C-264');
  const hasSecretShape = await requireExport('eventlog', 'hasSecretShape', 'FW-C-264');
  const body = 'Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv1Wx2';
  const shapes = [
    ...['gho_', 'ghu_', 'ghs_', 'ghr_'].map((p) => p + body),
    `ASIA${'Q7ZX41MNB2VC8LKJ'}`,
    `xox${'a'}-1234567890-abcdefghij`,
    `xox${'s'}-1234567890-abcdefghij`,
  ];
  for (const s of shapes) {
    const kind = s.slice(0, 4);
    const { value } = redactSecrets({ note: `token ${s} here` });
    check(!value.note.includes(s), `the event log keeps a ${kind}… token in the clear`);
    check(hasSecretShape(`x ${s} y`), `hasSecretShape does not see a ${kind}… token`);
  }
});
