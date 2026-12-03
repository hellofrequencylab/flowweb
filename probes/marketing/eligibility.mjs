// Probe for FW-C-211 (marketing eligibility check): `pnpm probe marketing/eligibility`. Tier 0.
// Read only: imports one package index and reads its files. No FW_HOME, no database, no network,
// no child process, nothing written.
//
// The surface this probe expects:
//   packages/marketing-eligibility/src/index.ts exports
//     checkEligibility(person, { now }) -> { status: 'eligible' | 'held' | 'suppressed', reasons: string[] }
//   person = {
//     consent?: 'granted' | string,          anything other than 'granted' (or absent) is unknown
//     evidence?: { source: string, captured_at: string } | null,   where the consent came from
//     signals?: [{ kind: 'opt_out' | 'reply' | 'complaint' | 'hard_bounce', at: string }],
//     touches?: [{ at: string }],            past outbound marketing touches
//   }
//   now is an ISO time the caller passes; the module never reads the clock.
//   Reason codes: OPTED_OUT, REPLIED, COMPLAINED, HARD_BOUNCED, LIFETIME_CAP (suppressed);
//   RECENT_TOUCH, CONSENT_UNKNOWN, EVIDENCE_MISSING (held). Every reason that applies is listed,
//   sorted, and the status is the strictest: suppressed over held over eligible.
//
// Proves, in order:
//   1. Granted consent with evidence, no blocking signal and no touches is eligible with no reasons.
//   2. Unknown or missing consent, and missing or incomplete evidence, are held.
//   3. Opt-out, reply, complaint and hard bounce each suppress with their own code.
//   4. Two lifetime touches suppress (LIFETIME_CAP); one old touch alone does not.
//   5. A touch inside the rolling seven days holds (RECENT_TOUCH); at exactly seven days it clears;
//      a touch whose time cannot be read counts as recent.
//   6. Several reasons are all listed, sorted, and suppressed wins over held.
//   7. The input is not changed and the same input gives the same answer.
//   8. The package does nothing else: no dependencies, and its source reaches no database,
//      provider, network, file system, process, environment or clock.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, probe, requireExport, requireFile, root } from '../c0/_lib.mjs';

const PKG = 'packages/marketing-eligibility';
const NOW = '2026-12-03T18:00:00.000Z';
const DAY = 86400000;
const ago = (ms) => new Date(Date.parse(NOW) - ms).toISOString();
const EVIDENCE = { source: 'signup_form', captured_at: '2026-11-01T17:00:00.000Z' };
const base = (extra = {}) => ({ consent: 'granted', evidence: EVIDENCE, signals: [], touches: [], ...extra });

function deepFreeze(v) {
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) deepFreeze(v[k]);
    Object.freeze(v);
  }
  return v;
}

function sourceFiles(dir) {
  let out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out = out.concat(sourceFiles(p));
    else if (/\.(ts|mts|js|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

await probe('marketing/eligibility', async () => {
  requireFile(`${PKG}/package.json`, 'the marketing eligibility package, row FW-C-211');
  requireFile(`${PKG}/src/index.ts`, 'the marketing eligibility module, row FW-C-211');
  const checkEligibility = await requireExport('marketing-eligibility', 'checkEligibility', 'FW-C-211');

  const run = (person) => {
    const r = checkEligibility(deepFreeze(structuredClone(person)), { now: NOW });
    check(r && typeof r === 'object', `checkEligibility returned ${JSON.stringify(r)}`);
    check(Array.isArray(r.reasons), `reasons is not a list: ${JSON.stringify(r)}`);
    return r;
  };
  const expect = (label, person, status, reasons) => {
    const r = run(person);
    const got = JSON.stringify({ status: r.status, reasons: r.reasons });
    const want = JSON.stringify({ status, reasons });
    check(got === want, `${label}: want ${want}, got ${got}`);
  };

  // 1. eligible
  expect('clean contact', base(), 'eligible', []);

  // 2. held: consent and evidence
  expect('consent unknown', base({ consent: 'unknown' }), 'held', ['CONSENT_UNKNOWN']);
  expect('consent absent', base({ consent: undefined }), 'held', ['CONSENT_UNKNOWN']);
  expect('evidence null', base({ evidence: null }), 'held', ['EVIDENCE_MISSING']);
  expect('evidence absent', base({ evidence: undefined }), 'held', ['EVIDENCE_MISSING']);
  expect('evidence without source', base({ evidence: { captured_at: EVIDENCE.captured_at } }), 'held', [
    'EVIDENCE_MISSING',
  ]);
  expect('evidence without time', base({ evidence: { source: 'signup_form' } }), 'held', ['EVIDENCE_MISSING']);
  expect('nothing known', {}, 'held', ['CONSENT_UNKNOWN', 'EVIDENCE_MISSING']);

  // 3. suppressed: signals
  for (const [kind, code] of [
    ['opt_out', 'OPTED_OUT'],
    ['reply', 'REPLIED'],
    ['complaint', 'COMPLAINED'],
    ['hard_bounce', 'HARD_BOUNCED'],
  ]) {
    expect(kind, base({ signals: [{ kind, at: ago(400 * DAY) }] }), 'suppressed', [code]);
  }

  // 4. lifetime cap
  expect('one old touch', base({ touches: [{ at: ago(30 * DAY) }] }), 'eligible', []);
  expect('two lifetime touches', base({ touches: [{ at: ago(90 * DAY) }, { at: ago(30 * DAY) }] }), 'suppressed', [
    'LIFETIME_CAP',
  ]);

  // 5. rolling seven days
  expect('touch 6d 23h ago', base({ touches: [{ at: ago(7 * DAY - 3600000) }] }), 'held', ['RECENT_TOUCH']);
  expect('touch exactly 7d ago', base({ touches: [{ at: ago(7 * DAY) }] }), 'eligible', []);
  expect('touch time unreadable', base({ touches: [{ at: 'not a time' }] }), 'held', ['RECENT_TOUCH']);

  // 6. several reasons, strictest wins
  expect(
    'opt-out with unknown consent and a recent touch',
    base({ consent: 'unknown', signals: [{ kind: 'opt_out', at: ago(DAY) }], touches: [{ at: ago(DAY) }] }),
    'suppressed',
    ['CONSENT_UNKNOWN', 'OPTED_OUT', 'RECENT_TOUCH'],
  );
  expect(
    'two touches, one recent',
    base({ touches: [{ at: ago(60 * DAY) }, { at: ago(2 * DAY) }] }),
    'suppressed',
    ['LIFETIME_CAP', 'RECENT_TOUCH'],
  );

  // 7. pure: frozen input accepted (run() freezes), same answer twice
  const p = base({ consent: 'unknown', touches: [{ at: ago(DAY) }] });
  check(JSON.stringify(run(p)) === JSON.stringify(run(p)), 'the same input gave two different answers');

  // 8. no side doors
  const manifest = JSON.parse(readFileSync(join(root, PKG, 'package.json'), 'utf8'));
  const deps = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies });
  check(deps.length === 0, `the package has runtime dependencies: ${deps.join(', ')}`);
  const banned = [
    [/\bfetch\s*\(/, 'fetch('],
    [/\bXMLHttpRequest\b|\bWebSocket\b/, 'a network client'],
    [/from\s+['"]node:|import\s*\(\s*['"]node:|require\s*\(/, 'a node: import or require'],
    [/from\s+['"](?!\.{1,2}\/)[^'"]+['"]/, 'an import from outside the package'],
    [/\bprocess\./, 'process.'],
    [/\bDate\.now\s*\(|new\s+Date\s*\(\s*\)/, 'the clock'],
    [/\bsetTimeout\b|\bsetInterval\b/, 'a timer'],
  ];
  for (const file of sourceFiles(join(root, PKG, 'src'))) {
    const code = readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    for (const [re, what] of banned) {
      check(!re.test(code), `${file.slice(root.length + 1)} uses ${what}`);
    }
  }
});
