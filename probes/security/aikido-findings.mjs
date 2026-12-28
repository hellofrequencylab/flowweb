// Probe for FW-C-255 (Aikido findings show on the Today page, read with a read-only key):
// `pnpm probe security/aikido-findings`.
// probe-timeout-s: 240
// Tier 0.
// Surfaces: the daemon fwd on a fresh FW_HOME (FW_VENDOR=fake), a stand-in Aikido on 127.0.0.1 named by
// FW_AIKIDO_URL, the credential file $FW_HOME/creds/crd_aikido, the route GET /v1/security/findings with
// the CLI token fwd prints, and the web Today panel (its checks are in probes/security/aikido-findings.spec.tsx,
// run with vitest in jsdom as probes/flows/today.mjs does).
//
// The surface this probe expects:
//   crd_aikido holds `<client_id>:<client_secret>` of a read-only Aikido API client. fwd gets a token with
//     POST <aikido>/api/oauth/token (HTTP basic auth with that id and secret, JSON body
//     { "grant_type": "client_credentials" }), then reads every page of
//     GET <aikido>/api/public/v1/open-issue-groups?page=N (Bearer token, 20 groups a page, an empty page ends).
//   GET /v1/security/findings (CLI token or paired session; 401 without)
//     -> 200 { data: { open, critical, high, top: [{ id, title, severity, url }], checked_at } }
//        open counts every open group; critical and high count groups by `severity`; top lists at most 5
//        critical or high groups, critical first; url is https://app.aikido.dev/... for that group.
//     -> 404 { error: { code: 'not_configured' } } when crd_aikido does not exist. fwd never calls Aikido then.
//     -> 502 when Aikido refuses the key or does not answer. The answer never contains the client secret.
//   fwd only ever reads Aikido: every request it sends is the token POST or a GET.
//   The Today panel shows "<critical + high> urgent security finding(s)" with a link to Aikido that opens in a
//     new tab, and shows nothing about security when that number is 0 or the route does not answer 200.
//
// Proves, in order:
//   1. Without crd_aikido the route answers 404 not_configured and Aikido is never called.
//   2. With crd_aikido the counts and the top list match the stand-in's 23 groups over two pages.
//   3. With Aikido refusing the key the route answers 502 and does not echo the secret.
//   4. fwd sent Aikido only the token POST and GETs, with the basic auth the key file names.
//   5. The Today panel checks pass (2 of them).
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer, request } from 'node:http';
import { createServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { check, DAEMON_BIN, freshHome, killAndWait, missing, probe, root, spawnTs, tmpDir, waitFor } from '../c0/_lib.mjs';

const NAME = 'security/aikido-findings';
const ID = 'probe-client-id';
const SECRET = 'probe-secret-not-real-9f8e7d6c5b4a';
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
    const req = request({ host: '127.0.0.1', port, path, method, headers, timeout: 20000 }, (res) => {
      let text = '';
      res.on('data', (d) => {
        text += d;
      });
      res.on('end', () => ok({ status: res.statusCode, body: text }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', bad);
    req.end();
  });
}

const json = (r) => {
  try {
    return JSON.parse(r.body);
  } catch {
    return null;
  }
};

// 23 open groups: 2 critical, 3 high, the rest medium or low. Page 1 holds 20, page 2 holds 3, page 3 is empty.
const SEV = ['critical', 'high', 'medium', 'low', 'medium', 'high', 'low', 'medium', 'critical', 'low', 'high'];
const GROUPS = Array.from({ length: 23 }, (_, i) => ({
  id: 9000 + i,
  type: 'sast',
  title: `Finding ${i}`,
  severity: SEV[i] ?? 'low',
  severity_score: SEV[i] === 'critical' ? 95 : SEV[i] === 'high' ? 75 : 30,
  status: 'open',
}));

async function fakeAikido() {
  const port = await freePort();
  const seen = [];
  const state = { refuse: false };
  const server = createHttpServer((req, res) => {
    let body = '';
    req.on('data', (d) => {
      body += d;
    });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      seen.push({ method: req.method, path: url.pathname, query: url.search, auth: req.headers.authorization ?? '', body });
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && url.pathname === '/api/oauth/token') {
        const want = `Basic ${Buffer.from(`${ID}:${SECRET}`).toString('base64')}`;
        if (state.refuse || req.headers.authorization !== want) {
          res.statusCode = 401;
          return res.end(JSON.stringify({ error: 'invalid_client' }));
        }
        return res.end(JSON.stringify({ access_token: 'probe-access-token', token_type: 'bearer', expires_in: 3600 }));
      }
      if (req.method === 'GET' && url.pathname === '/api/public/v1/open-issue-groups') {
        if (req.headers.authorization !== 'Bearer probe-access-token') {
          res.statusCode = 401;
          return res.end('{}');
        }
        const page = Number(url.searchParams.get('page') ?? 0);
        return res.end(JSON.stringify(GROUPS.slice(page * 20, page * 20 + 20)));
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  await new Promise((ok) => server.listen(port, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${port}`, seen, state, close: () => server.close() };
}

await probe(NAME, async () => {
  const home = freshHome('aikido-findings');
  const aikido = await fakeAikido();
  try {
    const port = await freePort();
    const env = { FW_HOME: home, FW_VENDOR: 'fake', FW_AIKIDO_URL: aikido.url };
    const d = spawnTs(DAEMON_BIN, ['--home', home, '--port', String(port)], { env });
    kids.push(d);
    await waitFor(() => /listening on/.test(d.output()) || d.exitCode !== null, { timeoutMs: 30000, what: 'fwd to listen' });
    check(d.exitCode === null, `fwd did not start: ${d.output().trim().split('\n')[0]}`);
    const tokenPath = /CLI token file: (\S+)/.exec(d.output())?.[1];
    check(tokenPath, 'fwd did not print "CLI token file: <path>"');
    const token = readFileSync(tokenPath, 'utf8').trim();
    const get = (t = token) => http(port, 'GET', '/v1/security/findings', t);

    // 1. Not set up.
    const none = await get();
    if (none.status === 404 && json(none)?.error?.code !== 'not_configured')
      missing('GET /v1/security/findings does not exist (row FW-C-255)');
    check(none.status === 404, `without crd_aikido the route answered ${none.status}: ${none.body.slice(0, 200)}`);
    check(aikido.seen.length === 0, 'fwd called Aikido with no key file');
    const anon = await get(null);
    check(anon.status === 401, `the route answered ${anon.status} with no token`);

    // 2. Set up.
    const creds = join(home, 'creds');
    mkdirSync(creds, { recursive: true, mode: 0o700 });
    writeFileSync(join(creds, 'crd_aikido'), `${ID}:${SECRET}\n`, { mode: 0o600 });
    const ok = await get();
    check(ok.status === 200, `with crd_aikido the route answered ${ok.status}: ${ok.body.slice(0, 300)}`);
    const data = json(ok)?.data ?? {};
    const crit = GROUPS.filter((g) => g.severity === 'critical').length;
    const high = GROUPS.filter((g) => g.severity === 'high').length;
    check(data.open === GROUPS.length, `open is ${data.open}, want ${GROUPS.length} (both pages read)`);
    check(data.critical === crit && data.high === high, `critical/high are ${data.critical}/${data.high}, want ${crit}/${high}`);
    check(Array.isArray(data.top) && data.top.length === Math.min(5, crit + high), `top lists ${data.top?.length} groups`);
    check(data.top[0]?.severity === 'critical', `the first top finding is ${data.top[0]?.severity}, not critical`);
    for (const t of data.top) {
      check(['critical', 'high'].includes(t.severity), `top holds a ${t.severity} finding`);
      check(/^https:\/\/app\.aikido\.dev\//.test(String(t.url)), `a top finding links to ${t.url}`);
      check(typeof t.title === 'string' && t.title.length > 0, 'a top finding has no title');
    }
    check(typeof data.checked_at === 'string' && !Number.isNaN(Date.parse(data.checked_at)), 'checked_at is not a time');

    // 3. Refused.
    aikido.state.refuse = true;
    rmSync(join(creds, 'crd_aikido'));
    writeFileSync(join(creds, 'crd_aikido'), `${ID}:${SECRET}\n`, { mode: 0o600 });
    const bad = await get();
    check(bad.status === 502, `with Aikido refusing the key the route answered ${bad.status}`);
    check(!bad.body.includes(SECRET) && !ok.body.includes(SECRET), 'an answer contains the client secret');
    check(!d.output().includes(SECRET), "fwd's output contains the client secret");

    // 4. Read only.
    for (const s of aikido.seen) {
      const isToken = s.method === 'POST' && s.path === '/api/oauth/token';
      check(isToken || s.method === 'GET', `fwd sent Aikido ${s.method} ${s.path}`);
      if (isToken) check(JSON.parse(s.body || '{}').grant_type === 'client_credentials', `the token request body is ${s.body}`);
    }
  } finally {
    aikido.close();
    for (const k of kids) if (k.exitCode === null) await killAndWait(k, 'SIGKILL');
  }

  // 5. The Today panel.
  const mods = join(root, 'packages/web/node_modules');
  const cfg = join(realpathSync(tmpDir('aikido-findings')), 'vitest.config.mjs');
  writeFileSync(
    cfg,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/security/aikido-findings.spec.tsx')], testTimeout: 30000 },
    }).replace(/}$/, '')}, resolve: { alias: [
      { find: /^react(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react`)} + '$1' },
      { find: /^react-dom(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react-dom`)} + '$1' },
      { find: '@testing-library/react', replacement: ${JSON.stringify(`${mods}/@testing-library/react`)} },
    ] } };\n`,
  );
  if (!existsSync(join(root, 'packages/web/src/flows/Today.tsx'))) missing('packages/web/src/flows/Today.tsx does not exist');
  const r = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', '--config', cfg], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
  });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const failed = out.split('\n').filter((l) => /✗|×|FAIL|AssertionError|Error:/.test(l)).slice(0, 8);
  check(r.status === 0, `the Today security checks failed (exit ${r.status}):\n${failed.join('\n') || out.slice(-800)}`);
  check(/Tests\s+2 passed/.test(out), `expected 2 Today security checks to pass:\n${out.slice(-400)}`);
});
