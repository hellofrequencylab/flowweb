// Probe for FW-C-276 (the Security officer reads every open security finding into one list and raises new
// urgent ones): `pnpm probe security/security-watch`. Tier 0.
// probe-timeout-s: 120
// Surfaces: the daemon fwd on a fresh FW_HOME, a stand-in gh CLI named by FW_GH_BIN, the routes
// GET /v1/security/reading, POST /v1/security/read and GET /v1/office with the CLI token fwd prints, and the
// files under $FW_HOME/security/.
// The surface this probe expects:
//   The flow config (the Owner's $FW_HOME copy of flows/site-improvement/config.json wins) carries
//   security { repos, every_hours, alert_seat: { team, role } }. On its own soon after it starts, then every
//   every_hours, and on POST /v1/security/read, fwd reads Aikido when crd_aikido is set (skipped, not failed,
//   when it is not) and runs `<gh> api repos/<repo>/dependabot/alerts?state=open...` and
//   `<gh> api repos/<repo>/code-scanning/alerts?state=open...` for each repo. It writes security/reading.json
//   { at, sources, counts, findings }, each finding { id, source, severity, title, where, url }, critical
//   first. A critical or high finding not seen in an earlier read gives the alert seat one to-do named
//   "Security: ..." that runs; medium and low ones do not. When no source can be read, POST answers 502 and the
//   reading is unchanged.
//
// Proves, in order:
//   1. fwd reads on its own soon after it starts: gh ran for both alert lists, and the reading exists.
//   2. The routes need the CLI token (401 without). GET shows the findings ranked critical first, with the
//      Dependabot and code scanning ones, counts that match, and Aikido skipped.
//   3. The first read's urgent findings gave the alert seat one "Security:" to-do.
//   4. A second read of the same alerts adds no to-do.
//   5. A new high alert adds one to-do; a new low alert adds none.
//   6. With gh failing for every list, POST answers 502 and the reading is unchanged.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { check, DAEMON_BIN, freshHome, killAndWait, missing, probe, spawnTs, waitFor } from '../c0/_lib.mjs';

const NAME = 'security/security-watch';
const REPO = 'acme/site';
const kids = [];

function freePort() {
  return new Promise((ok) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
}

function http(port, method, path, token) {
  return new Promise((ok, bad) => {
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    if (method === 'POST') headers['content-type'] = 'application/json';
    const req = request({ host: '127.0.0.1', port, path, method, headers, timeout: 30000 }, (res) => {
      let text = '';
      res.on('data', (d) => {
        text += d;
      });
      res.on('end', () => ok({ status: res.statusCode, body: text }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', bad);
    if (method === 'POST') req.write('{}');
    req.end();
  });
}

const json = (r) => {
  try {
    return JSON.parse(r.body);
  } catch {
    return undefined;
  }
};

const dep = (n, severity, pkg) => ({
  number: n,
  html_url: `https://github.com/${REPO}/security/dependabot/${n}`,
  dependency: { package: { name: pkg }, manifest_path: 'package.json' },
  security_advisory: { severity, summary: `${pkg} is vulnerable` },
});
const scan = (n, level, desc) => ({
  number: n,
  html_url: `https://github.com/${REPO}/security/code-scanning/${n}`,
  rule: { security_severity_level: level, description: desc },
  most_recent_instance: { location: { path: 'app/page.tsx' } },
});

/** A stand-in gh: answers `api <path>` from alerts.json, records argv, or fails when told to. */
function fakeGh(home) {
  const dir = join(home, 'fake-bin');
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, 'gh');
  const calls = join(dir, 'calls.jsonl');
  const fail = join(dir, 'fail');
  const data = join(dir, 'alerts.json');
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require('node:fs');
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ argv }) + '\\n');
if (fs.existsSync(${JSON.stringify(fail)})) { process.stderr.write('HTTP 403\\n'); process.exit(1); }
const d = JSON.parse(fs.readFileSync(${JSON.stringify(data)}, 'utf8'));
const path = argv[1] || '';
process.stdout.write(JSON.stringify(path.includes('/dependabot/') ? d.dependabot : path.includes('/code-scanning/') ? d.scanning : []));
`,
  );
  chmodSync(bin, 0o755);
  const set = (dependabot, scanning) => writeFileSync(data, JSON.stringify({ dependabot, scanning }));
  const read = () =>
    existsSync(calls)
      ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
      : [];
  return { bin, set, read, setFail: () => writeFileSync(fail, '1') };
}

async function startFwd(home, gh) {
  const port = await freePort();
  const env = { FW_HOME: home, FW_VENDOR: 'fake', FW_GH_BIN: gh.bin, FW_FREQUENCY_URL: 'http://127.0.0.1:9', FW_OUTCOMES_PULL_EVERY_MS: '3600000' };
  const d = spawnTs(DAEMON_BIN, ['--home', home, '--port', String(port)], { env });
  kids.push(d);
  await waitFor(() => /listening on/.test(d.output()) || d.exitCode !== null, { timeoutMs: 30000, what: 'fwd to listen' });
  check(d.exitCode === null, `fwd did not start: ${d.output().trim().split('\n')[0]}`);
  const tokenPath = /CLI token file: (\S+)/.exec(d.output())?.[1];
  check(tokenPath, 'fwd did not print "CLI token file: <path>"');
  return { d, port, token: readFileSync(tokenPath, 'utf8').trim() };
}

await probe(NAME, async () => {
  const home = freshHome('security-watch');
  const gh = fakeGh(home);
  try {
    const repoCfg = JSON.parse(readFileSync(new URL('../../flows/site-improvement/config.json', import.meta.url), 'utf8'));
    check(repoCfg.security && Array.isArray(repoCfg.security.repos), 'the flow config has no security section');
    const flowDir = join(home, 'flows', 'site-improvement');
    mkdirSync(flowDir, { recursive: true });
    writeFileSync(
      join(flowDir, 'config.json'),
      JSON.stringify({
        ...repoCfg,
        pull_hour: 23,
        watch: undefined,
        security: { repos: [REPO], every_hours: 6, alert_seat: { team: 'main', role: 'ceo' } },
      }),
    );
    gh.set([dep(1, 'high', 'next'), dep(2, 'medium', 'lodash')], [scan(7, 'critical', 'SQL built from user input')]);
    const readingFile = join(home, 'security', 'reading.json');

    // ---- 1. fwd reads on its own ---------------------------------------------------------------------------
    const f = await startFwd(home, gh);
    await waitFor(() => existsSync(readingFile), { timeoutMs: 60000, everyMs: 250, what: 'fwd to read the alerts on its own' });
    const paths = gh.read().map((c) => c.argv.join(' '));
    check(paths.some((p) => p.startsWith(`api repos/${REPO}/dependabot/alerts`) && p.includes('state=open')), `gh never listed Dependabot alerts: ${JSON.stringify(paths)}`);
    check(paths.some((p) => p.startsWith(`api repos/${REPO}/code-scanning/alerts`) && p.includes('state=open')), `gh never listed code scanning alerts: ${JSON.stringify(paths)}`);

    // ---- 2. the routes and the reading -----------------------------------------------------------------------
    check((await http(f.port, 'GET', '/v1/security/reading', null)).status === 401, 'GET without the token was not refused');
    check((await http(f.port, 'POST', '/v1/security/read', null)).status === 401, 'read without the token was not refused');
    const getReading = async () => json(await http(f.port, 'GET', '/v1/security/reading', f.token))?.data;
    let r = await getReading();
    if (r === undefined) missing('GET /v1/security/reading answered nothing readable (no route)');
    const list = r?.findings ?? [];
    check(list.length === 3, `the reading has ${list.length} findings, want 3: ${JSON.stringify(r).slice(0, 300)}`);
    check(list[0].severity === 'critical' && list[0].source === 'code_scanning', 'the critical finding is not first');
    check(list.every((x, i) => i === 0 || ['critical', 'high', 'medium', 'low'].indexOf(list[i - 1].severity) <= ['critical', 'high', 'medium', 'low'].indexOf(x.severity)), 'the findings are not ranked by severity');
    check(list.some((x) => x.source === 'dependabot' && x.severity === 'high' && x.url.includes('/dependabot/1')), 'the high Dependabot alert is missing or has no link');
    check(r.counts?.critical === 1 && r.counts?.high === 1 && r.counts?.medium === 1, `counts do not match: ${JSON.stringify(r.counts)}`);
    check(r.sources?.aikido?.ok === false && r.sources.aikido.skipped, `Aikido without a key is not recorded as skipped: ${JSON.stringify(r.sources?.aikido)}`);

    // ---- 3. one to-do for the first read's urgent findings ---------------------------------------------------
    const todos = async () => ((await http(f.port, 'GET', '/v1/office', f.token)).body.match(/"name":"Security: /g) ?? []).length;
    check((await todos()) === 1, `the first read left ${await todos()} "Security:" to-dos, want 1`);

    // ---- 4. the same alerts again: no new to-do ---------------------------------------------------------------
    const read = async () => {
      const res = await http(f.port, 'POST', '/v1/security/read', f.token);
      if (res.status === 404 || res.status === 405) missing(`POST /v1/security/read answered ${res.status} (no route)`);
      return res;
    };
    check((await read()).status === 200, 'a second read did not answer 200');
    check((await todos()) === 1, 'the same alerts read again added a to-do');

    // ---- 5. new high: one more to-do; new low: none ------------------------------------------------------------
    gh.set([dep(1, 'high', 'next'), dep(2, 'medium', 'lodash'), dep(3, 'high', 'sharp')], [scan(7, 'critical', 'SQL built from user input')]);
    check((await read()).status === 200, 'the read with a new high alert did not answer 200');
    check((await todos()) === 2, `a new high alert left ${await todos()} "Security:" to-dos, want 2`);
    gh.set([dep(1, 'high', 'next'), dep(2, 'medium', 'lodash'), dep(3, 'high', 'sharp'), dep(4, 'low', 'tiny')], [scan(7, 'critical', 'SQL built from user input')]);
    check((await read()).status === 200, 'the read with a new low alert did not answer 200');
    check((await todos()) === 2, 'a new low alert added a to-do');

    // ---- 6. every source down: 502, reading unchanged ---------------------------------------------------------
    const before = readFileSync(readingFile, 'utf8');
    gh.setFail();
    const down = await read();
    check(down.status === 502, `a read with every source down answered ${down.status}, want 502`);
    check(readFileSync(readingFile, 'utf8') === before, 'a failed read changed the reading');
    r = await getReading();
    check(r?.findings?.length === 5, 'the last good reading is no longer shown after a failed read');
  } finally {
    for (const k of kids) if (k.exitCode === null) await killAndWait(k, 'SIGKILL');
  }
});
