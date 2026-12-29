// Probe for FW-C-280 (the security watch reads GitHub alerts as the repos' owner, not whichever gh account is
// active): `pnpm probe security/security-gh-user`. Tier 0.
// probe-timeout-s: 120
// Surfaces: the daemon fwd on a fresh FW_HOME, a stand-in gh CLI named by FW_GH_BIN, POST /v1/security/read
// and GET /v1/security/reading with the CLI token fwd prints, and the files under $FW_HOME/security/.
// The surface this probe expects:
//   The flow config's security section may carry gh_user, a GitHub login. With it set, fwd runs
//   `<gh> auth token --user <gh_user>` and runs every `<gh> api ...` alert read with that token as GH_TOKEN.
//   The token is never written to $FW_HOME/security/ or printed by fwd. When gh has no such account, each
//   GitHub source records an error naming the account and no `api` call runs. The repo's flow config names
//   gh_user "hellofrequencylab".
//
// Proves, in order:
//   1. The repo's flow config reads alerts as hellofrequencylab.
//   2. With gh_user set, gh is asked for that account's token, every alert read carries it as GH_TOKEN, and the
//      reading holds the alerts (the stand-in refuses reads without it, as GitHub does for a non-admin).
//   3. The token appears in no file under $FW_HOME/security/ and not in fwd's output.
//   4. With gh_user naming an account gh does not have, POST answers 502, each GitHub source's error names the
//      account, and no alert read ran.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { check, DAEMON_BIN, freshHome, killAndWait, missing, probe, spawnTs, waitFor } from '../c0/_lib.mjs';

const NAME = 'security/security-gh-user';
const REPO = 'acme/site';
const OWNER = 'acme-owner';
const TOKEN = 'ghp_probe_owner_token_0123456789';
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

/** A stand-in gh with one signed-in account (OWNER). Alert reads without OWNER's token answer 403. */
function fakeGh(home) {
  const dir = join(home, 'fake-bin');
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, 'gh');
  const calls = join(dir, 'calls.jsonl');
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require('node:fs');
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ argv, gh_token: process.env.GH_TOKEN || null }) + '\\n');
if (argv[0] === 'auth' && argv[1] === 'token') {
  const u = argv[argv.indexOf('--user') + 1];
  if (u === ${JSON.stringify(OWNER)}) { process.stdout.write(${JSON.stringify(`${TOKEN}\n`)}); process.exit(0); }
  process.stderr.write('no account found for ' + u + '\\n'); process.exit(1);
}
if (process.env.GH_TOKEN !== ${JSON.stringify(TOKEN)}) { process.stderr.write('You are not authorized (HTTP 403)\\n'); process.exit(1); }
const path = argv[1] || '';
process.stdout.write(JSON.stringify(path.includes('/dependabot/')
  ? [{ number: 1, html_url: 'https://github.com/${REPO}/security/dependabot/1', dependency: { package: { name: 'next' }, manifest_path: 'package.json' }, security_advisory: { severity: 'high', summary: 'next is vulnerable' } }]
  : []));
`,
  );
  chmodSync(bin, 0o755);
  const read = () =>
    existsSync(calls)
      ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
      : [];
  return { bin, read, reset: () => writeFileSync(calls, '') };
}

function writeCfg(home, repoCfg, ghUser) {
  const flowDir = join(home, 'flows', 'site-improvement');
  mkdirSync(flowDir, { recursive: true });
  writeFileSync(
    join(flowDir, 'config.json'),
    JSON.stringify({
      ...repoCfg,
      pull_hour: 23,
      watch: undefined,
      security: { repos: [REPO], every_hours: 168, gh_user: ghUser, alert_seat: { team: 'main', role: 'ceo' } },
    }),
  );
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

const filesUnder = (dir) =>
  existsSync(dir) ? readdirSync(dir).map((n) => readFileSync(join(dir, n), 'utf8')) : [];

await probe(NAME, async () => {
  // ---- 1. the repo's config ---------------------------------------------------------------------------------
  const repoCfg = JSON.parse(readFileSync(new URL('../../flows/site-improvement/config.json', import.meta.url), 'utf8'));
  if (!repoCfg.security || !('gh_user' in repoCfg.security)) missing('the flow config security section has no gh_user');
  check(repoCfg.security.gh_user === 'hellofrequencylab', `the flow config reads alerts as ${JSON.stringify(repoCfg.security.gh_user)}, want "hellofrequencylab"`);

  const home = freshHome('security-gh-user');
  const gh = fakeGh(home);
  try {
    writeCfg(home, repoCfg, OWNER);
    const readingFile = join(home, 'security', 'reading.json');
    const f = await startFwd(home, gh);

    // ---- 2. alerts read with the owner's token -----------------------------------------------------------------
    await waitFor(() => existsSync(readingFile) || gh.read().some((c) => c.argv[0] === 'api'), { timeoutMs: 60000, everyMs: 250, what: 'fwd to read the alerts on its own' });
    const read = await http(f.port, 'POST', '/v1/security/read', f.token);
    if (read.status === 404 || read.status === 405) missing(`POST /v1/security/read answered ${read.status} (no route)`);
    const calls = gh.read();
    check(calls.some((c) => c.argv.join(' ') === `auth token --user ${OWNER}`), `gh was never asked for ${OWNER}'s token: ${JSON.stringify(calls.map((c) => c.argv.join(' ')))}`);
    const api = calls.filter((c) => c.argv[0] === 'api');
    check(api.length >= 2, `gh read ${api.length} alert lists, want both`);
    check(api.every((c) => c.gh_token === TOKEN), 'an alert read ran without the owner account token as GH_TOKEN');
    check(read.status === 200, `the read answered ${read.status}, want 200: ${read.body.slice(0, 200)}`);
    const r = json(await http(f.port, 'GET', '/v1/security/reading', f.token))?.data;
    check(r?.sources?.[`dependabot:${REPO}`]?.ok === true, `Dependabot was not read as the owner: ${JSON.stringify(r?.sources)}`);
    check(r?.findings?.some((x) => x.source === 'dependabot' && x.severity === 'high'), 'the owner-only alert is not in the reading');

    // ---- 3. the token is kept out of files and output ----------------------------------------------------------
    check(!filesUnder(join(home, 'security')).some((t) => t.includes(TOKEN)), 'the gh token was written under $FW_HOME/security/');
    check(!f.d.output().includes(TOKEN), 'fwd printed the gh token');
    await killAndWait(f.d, 'SIGKILL');

    // ---- 4. an account gh does not have ------------------------------------------------------------------------
    writeCfg(home, repoCfg, 'nobody-here');
    const g = await startFwd(home, gh);
    await new Promise((ok) => setTimeout(ok, 1500));
    gh.reset();
    const bad = await http(g.port, 'POST', '/v1/security/read', g.token);
    check(bad.status === 502, `a read as a missing account answered ${bad.status}, want 502`);
    check(!gh.read().some((c) => c.argv[0] === 'api'), 'alert reads ran without the named account');
    const fail = JSON.parse(readFileSync(join(home, 'security', 'last-failure.json'), 'utf8'));
    const ghSources = Object.entries(fail.sources ?? {}).filter(([k]) => k !== 'aikido');
    check(ghSources.length === 2, `last-failure.json has ${ghSources.length} GitHub sources, want 2`);
    check(ghSources.every(([, v]) => String(v.error ?? '').includes('nobody-here')), `a GitHub source error does not name the account: ${JSON.stringify(fail.sources)}`);
  } finally {
    for (const k of kids) if (k.exitCode === null) await killAndWait(k, 'SIGKILL');
  }
});
