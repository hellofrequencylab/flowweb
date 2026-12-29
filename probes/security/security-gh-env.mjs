// Probe for FW-C-281 (the security watch asks gh for the named account's token, not whatever token the daemon
// happens to inherit): `pnpm probe security/security-gh-env`. Tier 0.
// probe-timeout-s: 120
// Surfaces: the daemon fwd on a fresh FW_HOME started with a stale GH_TOKEN and GITHUB_TOKEN in its environment,
// a stand-in gh CLI named by FW_GH_BIN, POST /v1/security/read and GET /v1/security/reading.
// The surface this probe expects:
//   gh answers `auth token` with an inherited GH_TOKEN or GITHUB_TOKEN when one is set, whichever account is
//   asked for. fwd runs `<gh> auth token --user <gh_user>` with GH_TOKEN, GITHUB_TOKEN, GH_ENTERPRISE_TOKEN and
//   GITHUB_ENTERPRISE_TOKEN removed from that one call's environment, so the token it gets is the named
//   account's. Every alert read still carries that account's token as GH_TOKEN.
//
// Proves, in order:
//   1. The token lookup ran with no inherited GitHub token in its environment.
//   2. Every alert read carried the named account's token, not the stale one, and the reading holds the alerts.
//   3. Neither token is written under $FW_HOME/security/ or printed by fwd.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { check, DAEMON_BIN, freshHome, killAndWait, missing, probe, spawnTs, waitFor } from '../c0/_lib.mjs';

const NAME = 'security/security-gh-env';
const REPO = 'acme/site';
const OWNER = 'acme-owner';
const TOKEN = 'ghp_probe_owner_token_0123456789';
const STALE = 'ghp_probe_stale_inherited_token_99';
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
const inherited = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'].filter((k) => process.env[k]);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ argv, gh_token: process.env.GH_TOKEN || null, inherited }) + '\\n');
if (argv[0] === 'auth' && argv[1] === 'token') {
  const env = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || process.env.GH_ENTERPRISE_TOKEN || process.env.GITHUB_ENTERPRISE_TOKEN;
  if (env) { process.stdout.write(env + '\\n'); process.exit(0); }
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
  const env = { GH_TOKEN: STALE, GITHUB_TOKEN: STALE, GH_ENTERPRISE_TOKEN: STALE, GITHUB_ENTERPRISE_TOKEN: STALE, FW_HOME: home, FW_VENDOR: 'fake', FW_GH_BIN: gh.bin, FW_FREQUENCY_URL: 'http://127.0.0.1:9', FW_OUTCOMES_PULL_EVERY_MS: '3600000' };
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
  const repoCfg = JSON.parse(readFileSync(new URL('../../flows/site-improvement/config.json', import.meta.url), 'utf8'));
  const home = freshHome('security-gh-env');
  const gh = fakeGh(home);
  try {
    writeCfg(home, repoCfg, OWNER);
    const readingFile = join(home, 'security', 'reading.json');
    const f = await startFwd(home, gh);
    await waitFor(() => existsSync(readingFile) || gh.read().some((c) => c.argv[0] === 'api'), { timeoutMs: 60000, everyMs: 250, what: 'fwd to read the alerts on its own' });
    const read = await http(f.port, 'POST', '/v1/security/read', f.token);
    if (read.status === 404 || read.status === 405) missing(`POST /v1/security/read answered ${read.status} (no route)`);
    const calls = gh.read();

    // ---- 1. the lookup ran clean --------------------------------------------------------------------------------
    const lookups = calls.filter((c) => c.argv[0] === 'auth' && c.argv[1] === 'token');
    check(lookups.length >= 1, `gh was never asked for ${OWNER}'s token`);
    for (const c of lookups) {
      if (c.inherited.length) missing(`the token lookup ran with ${c.inherited.join(', ')} inherited, so gh answered that token instead of ${OWNER}'s`);
    }

    // ---- 2. reads carry the owner's token -----------------------------------------------------------------------
    const api = calls.filter((c) => c.argv[0] === 'api');
    check(api.length >= 2, `gh read ${api.length} alert lists, want both`);
    check(api.every((c) => c.gh_token === TOKEN), `an alert read carried ${api.find((c) => c.gh_token !== TOKEN)?.gh_token === STALE ? 'the stale inherited token' : 'no owner token'} as GH_TOKEN`);
    check(read.status === 200, `the read answered ${read.status}, want 200: ${read.body.slice(0, 200)}`);
    const r = json(await http(f.port, 'GET', '/v1/security/reading', f.token))?.data;
    check(r?.sources?.[`dependabot:${REPO}`]?.ok === true, `Dependabot was not read as the owner: ${JSON.stringify(r?.sources)}`);

    // ---- 3. nothing written or printed --------------------------------------------------------------------------
    const files = filesUnder(join(home, 'security'));
    check(!files.some((t) => t.includes(TOKEN) || t.includes(STALE)), 'a gh token was written under $FW_HOME/security/');
    check(!f.d.output().includes(TOKEN) && !f.d.output().includes(STALE), 'fwd printed a gh token');
  } finally {
    for (const k of kids) if (k.exitCode === null) await killAndWait(k, 'SIGKILL');
  }
});
