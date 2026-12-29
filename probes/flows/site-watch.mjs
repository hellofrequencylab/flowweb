// Probe for FW-C-275 (the Site watcher checks the site every hour and raises an alert when it breaks):
// `pnpm probe flows/site-watch`. Tier 0.
// probe-timeout-s: 180
// Surfaces: the daemon fwd on a fresh FW_HOME, a stand-in Frequency on 127.0.0.1 named by FW_FREQUENCY_URL,
// a stand-in Vercel CLI named by FW_VERCEL_CLI_BIN, credential file crd_vercellogs under $FW_HOME/creds, the
// routes GET /v1/flows/site-improvement, POST /v1/flows/site-improvement/watch and GET /v1/office with the
// CLI token fwd prints, and the flow's files under $FW_HOME/flows/site-improvement/watch/.
// The surface this probe expects:
//   The flow's config (the Owner's $FW_HOME copy wins) carries watch { every_minutes, pages, spike_ratio,
//   min_errors, timeout_ms, alert_seat: { team, role } }. On its own soon after it starts, then every
//   every_minutes, and on POST .../watch, fwd GETs each page on the site and runs
//   `<cli> logs ... --query level:error --since <every_minutes>m --json` with the crd_vercellogs token, and
//   appends one line to watch/history.jsonl. GET /v1/flows/site-improvement answers data.watch
//   { last: { at, pages: [{ path, status, ok }], errors }, open: [alert], closed: [alert] }, each alert
//   { id, kind: page_down | error_spike, title, where, opened_at, closed_at, task }.
//   A page that fails two checks in a row opens one page_down alert; a healthy check closes it. An hour's
//   errors at or over min_errors and spike_ratio times the average of the earlier checks (at least 6 of
//   them) open one error_spike alert. Opening an alert gives the alert seat one to-do named "Site alert: ..."
//   that runs (the probe uses main/ceo, a seat every fwd has). When the logs cannot be read, errors is null (never 0) and an open spike alert stays open.
//
// Proves, in order:
//   1. fwd checks on its own soon after it starts: both pages were fetched, the CLI ran with the token, the
//      error query and a one-hour window, and history.jsonl has a line.
//   2. The routes need the CLI token (401 without). GET shows the last check with both pages ok.
//   3. One failed check of a page opens nothing; a second opens one page_down alert for that page, with a
//      to-do on the alert seat named "Site alert: ...". A third failure opens no second alert.
//   4. A healthy check closes the page_down alert.
//   5. After 6 quiet checks, an hour with 40 errors opens one error_spike alert with its own to-do.
//   6. With the logs unreadable, errors is null, and the spike alert stays open.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, request } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { check, DAEMON_BIN, freshHome, killAndWait, missing, probe, spawnTs, waitFor } from '../c0/_lib.mjs';

const NAME = 'flows/site-watch';
const KEY = 'site-improvement';
const TOKEN = 'probe-vercel-token-not-real-654321';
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

/** A stand-in site: GET pages answer 200 unless told otherwise; anything else answers 404. */
async function fakeSite() {
  const gets = [];
  const status = new Map();
  const port = await freePort();
  const server = createHttpServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.method === 'GET') {
        gets.push(req.url);
        const code = status.get(req.url) ?? 200;
        res.writeHead(code, { 'content-type': 'text/html' });
        return res.end(code === 200 ? '<html>ok</html>' : 'broken');
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise((ok) => server.listen(port, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${port}`, gets, status, close: () => server.close() };
}

/** A stand-in `vercel`: records argv and the token, prints the number of error lines in `count`, or fails. */
function fakeCli(home) {
  const dir = join(home, 'fake-bin');
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, 'vercel');
  const calls = join(dir, 'calls.jsonl');
  const fail = join(dir, 'fail');
  const count = join(dir, 'count');
  writeFileSync(count, '2');
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ argv: process.argv.slice(2), token: process.env.VERCEL_TOKEN }) + '\\n');
if (fs.existsSync(${JSON.stringify(fail)})) { process.stderr.write('not authorized\\n'); process.exit(1); }
const n = Number(fs.readFileSync(${JSON.stringify(count)}, 'utf8'));
const out = [];
for (let i = 0; i < n; i++) out.push(JSON.stringify({ type: 'log', data: { level: 'error', message: 'Error: boom ' + (i % 3), route: '/events' } }));
process.stdout.write(out.join('\\n') + '\\n');
`,
  );
  chmodSync(bin, 0o755);
  const read = () =>
    existsSync(calls)
      ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
      : [];
  return {
    bin,
    read,
    setCount: (n) => writeFileSync(count, String(n)),
    setFail: () => writeFileSync(fail, '1'),
    clearFail: () => rmSync(fail, { force: true }),
  };
}

async function startFwd(home, site, cli) {
  const port = await freePort();
  const env = {
    FW_HOME: home,
    FW_VENDOR: 'fake',
    FW_FREQUENCY_URL: site.url,
    FW_VERCEL_CLI_BIN: cli.bin,
    FW_OUTCOMES_PULL_EVERY_MS: '3600000',
  };
  const d = spawnTs(DAEMON_BIN, ['--home', home, '--port', String(port)], { env });
  kids.push(d);
  await waitFor(() => /listening on/.test(d.output()) || d.exitCode !== null, { timeoutMs: 30000, what: 'fwd to listen' });
  check(d.exitCode === null, `fwd did not start: ${d.output().trim().split('\n')[0]}`);
  const tokenPath = /CLI token file: (\S+)/.exec(d.output())?.[1];
  check(tokenPath, 'fwd did not print "CLI token file: <path>"');
  return { d, port, token: readFileSync(tokenPath, 'utf8').trim() };
}

await probe(NAME, async () => {
  const home = freshHome('site-watch');
  const site = await fakeSite();
  const cli = fakeCli(home);
  try {
    const flowDir = join(home, 'flows', KEY);
    const historyFile = join(flowDir, 'watch', 'history.jsonl');
    const base = `/v1/flows/${KEY}`;
    const repoCfg = JSON.parse(readFileSync(new URL(`../../flows/${KEY}/config.json`, import.meta.url), 'utf8'));
    check(repoCfg.watch && Array.isArray(repoCfg.watch.pages), 'the flow config has no watch section');
    mkdirSync(flowDir, { recursive: true });
    writeFileSync(
      join(flowDir, 'config.json'),
      JSON.stringify({
        ...repoCfg,
        pull_hour: 23,
        watch: {
          ...repoCfg.watch,
          every_minutes: 60,
          pages: ['/', '/events'],
          spike_ratio: 3,
          min_errors: 10,
          timeout_ms: 5000,
          alert_seat: { team: 'main', role: 'ceo' },
        },
      }),
    );
    mkdirSync(join(home, 'creds'), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, 'creds', 'crd_vercellogs'), TOKEN, { mode: 0o600 });

    // ---- 1. fwd checks on its own --------------------------------------------------------------------------
    const f = await startFwd(home, site, cli);
    await waitFor(() => existsSync(historyFile), { timeoutMs: 60000, everyMs: 250, what: 'fwd to check the site on its own' });
    check(site.gets.includes('/') && site.gets.includes('/events'), `fwd did not fetch both pages: ${JSON.stringify(site.gets)}`);
    const call = cli.read().find((c) => c.argv?.includes('--since') && c.argv[c.argv.indexOf('--since') + 1] === '60m');
    check(call, `the CLI never ran with a one-hour window: ${JSON.stringify(cli.read().map((c) => c.argv.join(' ')))}`);
    check(call.token === TOKEN && call.argv.join(' ').includes('level:error'), 'the CLI did not get the token or the error query');

    // ---- 2. the routes -------------------------------------------------------------------------------------
    check((await http(f.port, 'GET', base, null)).status === 401, 'GET without the token was not refused');
    check((await http(f.port, 'POST', `${base}/watch`, null)).status === 401, 'watch without the token was not refused');
    const watch = async () => {
      const r = await http(f.port, 'POST', `${base}/watch`, f.token);
      if (r.status === 404 || r.status === 405) missing(`POST ${base}/watch answered ${r.status} (no watch route)`);
      check(r.status === 200, `POST ${base}/watch answered ${r.status}: ${r.body.slice(0, 200)}`);
      return json(await http(f.port, 'GET', base, f.token))?.data?.watch;
    };
    const first = json(await http(f.port, 'GET', base, f.token))?.data?.watch;
    check(first?.last?.pages?.length === 2 && first.last.pages.every((p) => p.ok && p.status === 200), `GET shows no healthy last check: ${JSON.stringify(first).slice(0, 300)}`);
    check(first.last.errors === 2, `the last check counted ${first?.last?.errors} errors, want 2`);

    // ---- 3. a page down twice opens one alert --------------------------------------------------------------
    site.status.set('/events', 500);
    let w = await watch();
    check((w.open ?? []).length === 0, `one failed check opened an alert: ${JSON.stringify(w.open)}`);
    w = await watch();
    const down = (w.open ?? []).filter((a) => a.kind === 'page_down');
    check(down.length === 1 && down[0].where === '/events', `two failed checks did not open one page_down alert: ${JSON.stringify(w.open)}`);
    check(typeof down[0].task === 'string' && down[0].title, 'the page_down alert has no title or to-do');
    const office = (await http(f.port, 'GET', '/v1/office', f.token)).body;
    check(office.includes(down[0].task) && office.includes('Site alert:'), 'the alert seat has no "Site alert:" to-do');
    w = await watch();
    check((w.open ?? []).filter((a) => a.kind === 'page_down').length === 1, 'a third failure opened a second alert');

    // ---- 4. a healthy check closes it ----------------------------------------------------------------------
    site.status.delete('/events');
    w = await watch();
    check(!(w.open ?? []).some((a) => a.kind === 'page_down'), 'a healthy check left the page_down alert open');
    check((w.closed ?? []).some((a) => a.id === down[0].id && a.closed_at), 'the closed alert is not listed with closed_at');

    // ---- 5. an error spike ----------------------------------------------------------------------------------
    for (let i = 0; i < 6; i++) await watch();
    cli.setCount(40);
    w = await watch();
    const spike = (w.open ?? []).filter((a) => a.kind === 'error_spike');
    check(spike.length === 1 && w.last.errors === 40, `40 errors after quiet hours did not open one spike alert: ${JSON.stringify(w).slice(0, 400)}`);
    check(typeof spike[0].task === 'string' && spike[0].task !== down[0].task, 'the spike alert has no to-do of its own');
    w = await watch();
    check((w.open ?? []).filter((a) => a.kind === 'error_spike').length === 1, 'a second spiking hour opened a second alert');

    // ---- 6. unreadable logs are not zero --------------------------------------------------------------------
    cli.setFail();
    w = await watch();
    check(w.last.errors === null, `with the logs unreadable the check recorded errors ${w.last.errors}, want null`);
    check((w.open ?? []).some((a) => a.kind === 'error_spike'), 'unreadable logs closed the spike alert');
    cli.clearFail();
  } finally {
    site.close();
    for (const k of kids) if (k.exitCode === null) await killAndWait(k, 'SIGKILL');
  }
});
