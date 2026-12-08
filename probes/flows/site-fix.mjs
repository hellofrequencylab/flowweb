// Probe for FW-C-221 (an approved site fix becomes a draft pull request, and a merged one is checked a week
// on): `pnpm probe flows/site-fix`. Tier 0.
// Surfaces: the daemon fwd on a fresh FW_HOME with FW_VENDOR=fake, a bare git repository standing in for the
// site's GitHub repository (FW_SITE_REPO_URL), a stand-in GitHub CLI (FW_GH_BIN), the flow's proposals/ and
// findings.json under $FW_HOME/flows/site-improvement/, and the routes under /v1/flows/site-improvement with
// the CLI token fwd prints.
// The surface this probe expects:
//   POST .../proposals/{id}/build (Owner only) builds an APPROVED proposal: the flow's engine changes a new
//   branch flowweb/site-fix-* of the site's main in a worktree, fwd checks the commit, pushes the branch to
//   the site's origin and opens a DRAFT pull request into main through `<gh> api repos/<repo>/pulls` with
//   draft=true. It answers the proposal in state pr_open with pr_url, pr_number and branch, and removes the
//   worktree. A proposal that is not approved answers 409. POST .../check asks `<gh> api
//   repos/<repo>/pulls/<n>`: a merged pull request moves the proposal to merged; seven days after the merge
//   the finding's numbers are compared with the proposal's baseline and the verdict is stored in the
//   proposal's check and in learnings.jsonl, and an improved finding becomes fixed. FlowWeb never merges.
//
// Proves, in order:
//   1. The build route needs the CLI token; a waiting proposal answers 409.
//   2. Building the approved proposal answers pr_open; the bare repository has the branch with one commit on
//      top of main that changes the site file; the CLI opened a draft pull request from that branch into
//      main; the worktree is gone; nothing was merged into main.
//   3. Building it again answers 409.
//   4. With the pull request merged eight days ago and the error gone, check moves it to merged with verdict
//      improved, writes learnings.jsonl and marks the finding fixed.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { check, DAEMON_BIN, freshHome, killAndWait, missing, probe, spawnTs, waitFor } from '../c0/_lib.mjs';

const NAME = 'flows/site-fix';
const KEY = 'site-improvement';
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
    const req = request({ host: '127.0.0.1', port, path, method, headers, timeout: 60000 }, (res) => {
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

const proposal = (id, state) => ({
  id,
  finding_id: 'error-aaa',
  title: 'Guard the pages list before using it',
  problem: 'Hosted Space pages crash.',
  cause: 'PAGES is a string, not a list.',
  fix: 'Check Array.isArray before includes.',
  files: ['page.tsx'],
  metric: 'hits of this error per day',
  expect: 'zero within a day',
  risk: 'low',
  confidence: 'high',
  state,
  created_at: '2026-12-01T06:30:00.000Z',
  baseline: { score: 240, hits: 12 },
});

await probe(NAME, async () => {
  const home = freshHome('site-fix');
  const flowDir = join(home, 'flows', KEY);
  // The site's repository: a bare origin with one commit on main.
  const origin = join(home, 'origin.git');
  const seed = join(home, 'seed');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  mkdirSync(seed);
  const g = (cwd, ...a) =>
    execFileSync('git', ['-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...a], { cwd, encoding: 'utf8' }).trim();
  g(seed, 'init', '-q', '-b', 'main');
  writeFileSync(join(seed, 'page.tsx'), 'export const PAGES = "not a list";\n');
  g(seed, 'add', '.');
  g(seed, 'commit', '-q', '-m', 'site');
  g(seed, 'push', '-q', origin, 'main');
  const mainBefore = g(origin, 'rev-parse', 'main');
  // A stand-in GitHub CLI: records each call; POST answers a new draft, GET answers merged eight days ago.
  const bin = join(home, 'fake-bin');
  mkdirSync(bin);
  const calls = join(bin, 'calls.jsonl');
  const merged = new Date(Date.now() - 8 * 86_400_000).toISOString();
  writeFileSync(
    join(bin, 'gh'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(a) + '\\n');
if (a.includes('-f')) process.stdout.write(JSON.stringify({ number: 7, html_url: 'https://github.com/example/site/pull/7', draft: true }));
else process.stdout.write(JSON.stringify({ number: 7, state: 'closed', merged_at: ${JSON.stringify(merged)} }));
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  // The Owner's config (no daily read), one finding last seen long ago, an approved and a waiting proposal.
  const repoCfg = JSON.parse(readFileSync(new URL(`../../flows/${KEY}/config.json`, import.meta.url), 'utf8'));
  mkdirSync(join(flowDir, 'proposals'), { recursive: true });
  writeFileSync(join(flowDir, 'config.json'), JSON.stringify({ ...repoCfg, pull_hour: 99 }));
  const old = '2026-11-20';
  writeFileSync(
    join(flowDir, 'findings.json'),
    JSON.stringify({
      day: old,
      findings: [{ id: 'error-aaa', kind: 'error', title: 't', where: '/hosted/[host]', evidence: { hits: 12 }, score: 240, first_seen: old, last_seen: old, days_seen: 3, state: 'proposed' }],
    }),
  );
  writeFileSync(join(flowDir, 'proposals', 'prp_ok.json'), JSON.stringify(proposal('prp_ok', 'approved')));
  writeFileSync(join(flowDir, 'proposals', 'prp_wait.json'), JSON.stringify(proposal('prp_wait', 'waiting')));

  const port = await freePort();
  const env = { FW_HOME: home, FW_VENDOR: 'fake', FW_SITE_REPO_URL: origin, FW_GH_BIN: join(bin, 'gh'), FW_OUTCOMES_PULL_EVERY_MS: '3600000' };
  const d = spawnTs(DAEMON_BIN, ['--home', home, '--port', String(port)], { env });
  kids.push(d);
  try {
    await waitFor(() => /listening on/.test(d.output()) || d.exitCode !== null, { timeoutMs: 30000, what: 'fwd to listen' });
    check(d.exitCode === null, `fwd did not start: ${d.output().trim().split('\n')[0]}`);
    const tokenPath = /CLI token file: (\S+)/.exec(d.output())?.[1];
    check(tokenPath, 'fwd did not print "CLI token file: <path>"');
    const token = readFileSync(tokenPath, 'utf8').trim();
    const base = `/v1/flows/${KEY}`;

    // ---- 1. token and state -------------------------------------------------------------------------------
    const nope = await http(port, 'POST', `${base}/proposals/prp_ok/build`, null);
    if (nope.status === 404 || nope.status === 405) missing(`POST ${base}/proposals/{id}/build answered ${nope.status} (no build route)`);
    check(nope.status === 401, `a build without the token answered ${nope.status}`);
    const waiting = await http(port, 'POST', `${base}/proposals/prp_wait/build`, token);
    check(waiting.status === 409, `building a waiting proposal answered ${waiting.status}, want 409`);

    // ---- 2. build --------------------------------------------------------------------------------------------
    const r = await http(port, 'POST', `${base}/proposals/prp_ok/build`, token);
    check(r.status === 200, `a build answered ${r.status}: ${r.body.slice(0, 300)}`);
    const p = json(r)?.data;
    check(p?.state === 'pr_open' && p?.pr_url === 'https://github.com/example/site/pull/7' && p?.pr_number === 7, `the built proposal: ${JSON.stringify(p)}`);
    check(typeof p.branch === 'string' && p.branch.startsWith('flowweb/site-fix-'), `the branch: ${p.branch}`);
    const head = g(origin, 'rev-parse', p.branch);
    check(g(origin, 'rev-parse', `${p.branch}~1`) === mainBefore, 'the branch is not one commit on top of main');
    check(g(origin, 'diff', '--name-only', mainBefore, head) === 'page.tsx', 'the commit does not change the site file');
    check(g(origin, 'rev-parse', 'main') === mainBefore, 'main moved: something was merged');
    const ghCalls = readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const create = ghCalls.find((a) => a.includes('-f'));
    const arg = (k) => create?.find((x) => typeof x === 'string' && x.startsWith(`${k}=`));
    check(create?.[1]?.endsWith('/pulls') && arg('draft') === 'draft=true' && arg('base') === 'base=main' && arg('head') === `head=${p.branch}`, `the pull request call: ${JSON.stringify(create)}`);
    check(!existsSync(join(flowDir, 'builds', 'prp_ok')) || readdirSync(join(flowDir, 'builds', 'prp_ok')).length === 0, 'the build worktree was left behind');

    // ---- 3. once ----------------------------------------------------------------------------------------------
    const again = await http(port, 'POST', `${base}/proposals/prp_ok/build`, token);
    check(again.status === 409, `building it again answered ${again.status}, want 409`);

    // ---- 4. check a week after the merge -----------------------------------------------------------------------
    const c = await http(port, 'POST', `${base}/check`, token);
    check(c.status === 200, `check answered ${c.status}: ${c.body.slice(0, 200)}`);
    const after = JSON.parse(readFileSync(join(flowDir, 'proposals', 'prp_ok.json'), 'utf8'));
    check(after.state === 'merged' && after.merged_at === merged, `after check: ${JSON.stringify(after).slice(0, 300)}`);
    check(after.check?.verdict === 'improved', `the verdict: ${JSON.stringify(after.check)}`);
    const learned = existsSync(join(flowDir, 'learnings.jsonl')) ? readFileSync(join(flowDir, 'learnings.jsonl'), 'utf8') : '';
    check(learned.includes('"verdict":"improved"') && learned.includes('prp_ok'), `learnings.jsonl: ${learned}`);
    const f = JSON.parse(readFileSync(join(flowDir, 'findings.json'), 'utf8')).findings[0];
    check(f.state === 'fixed', `the finding is ${f.state}, want fixed`);
  } finally {
    for (const k of kids) if (k.exitCode === null) await killAndWait(k, 'SIGKILL');
  }
});
