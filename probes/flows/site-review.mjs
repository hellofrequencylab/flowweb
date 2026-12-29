// Probe for FW-C-278 (a second vendor reviews every fix pull request the site-improvement flow opens):
// `pnpm probe flows/site-review`. Tier 0.
// Surfaces: the daemon fwd on a fresh FW_HOME with FW_VENDOR=fake, a bare git repository standing in for the
// site's GitHub repository (FW_SITE_REPO_URL) with two fix branches, a stand-in GitHub CLI (FW_GH_BIN), the
// flow's proposals/ under $FW_HOME/flows/site-improvement/, the routes under /v1/flows/site-improvement and
// GET /v1/office, with the CLI token fwd prints.
// The surface this probe expects:
//   The flow config has a review section. POST .../proposals/{id}/review (Owner only) reviews a proposal in
//   state pr_open: fwd fetches its branch, gives the reviewer the proposal, the diff and a read-only checkout,
//   and the reviewer writes review.json. fwd stores proposal.review {state concur|object|skipped|failed,
//   vendor, summary, concerns, comment_url, at}, posts one comment through `<gh> api
//   repos/<repo>/issues/<n>/comments`, and an objection gives review.alert_seat one "Fix PR review:" to-do.
//   A proposal whose builder is unknown is skipped without a comment. A proposal that is not pr_open answers
//   409. FlowWeb never approves or merges.
//
// Proves, in order:
//   1. The review route needs the CLI token; a waiting proposal answers 409.
//   2. A change that adds a debug line is objected to: the review lists the concern, one comment on pull 7
//      says it objects, the alert seat has one "Fix PR review:" to-do, and the review checkout is gone.
//   3. A clean change is concurred with: one comment on pull 8, no new to-do.
//   4. A proposal with no known builder is skipped: no comment.
//   5. Nothing was approved or merged: main did not move and no gh call merges or approves.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { check, DAEMON_BIN, freshHome, killAndWait, missing, probe, spawnTs, waitFor } from '../c0/_lib.mjs';

const NAME = 'flows/site-review';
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

const proposal = (id, state, extra = {}) => ({
  id,
  finding_id: 'error-aaa',
  title: `Guard the pages list (${id})`,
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
  ...extra,
});

await probe(NAME, async () => {
  const repoCfg = JSON.parse(readFileSync(new URL(`../../flows/${KEY}/config.json`, import.meta.url), 'utf8'));
  if (!repoCfg.review) missing('the flow config has no review section');
  const home = freshHome('site-review');
  const flowDir = join(home, 'flows', KEY);
  // The site's repository: main, and two fix branches one commit on top of it.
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
  const branch = (name, body) => {
    g(seed, 'checkout', '-q', '-B', name, 'main');
    writeFileSync(join(seed, 'page.tsx'), body);
    g(seed, 'commit', '-q', '-am', name);
    g(seed, 'push', '-q', origin, name);
  };
  branch('flowweb/site-fix-noisy', 'export const PAGES = ["a"];\nconsole.log(PAGES);\n');
  branch('flowweb/site-fix-clean', 'export const PAGES = ["a"];\n');
  // A stand-in GitHub CLI: records each call and answers a comment's URL.
  const bin = join(home, 'fake-bin');
  mkdirSync(bin);
  const calls = join(bin, 'calls.jsonl');
  writeFileSync(
    join(bin, 'gh'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(a) + '\\n');
const m = /issues\\/(\\d+)\\/comments/.exec(a[1] || '');
process.stdout.write(JSON.stringify(m ? { html_url: 'https://github.com/example/site/pull/' + m[1] + '#issuecomment-1' } : {}));
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  const ghCalls = () =>
    existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  // A fresh home has only the main office, so the alert seat is its CEO.
  mkdirSync(join(flowDir, 'proposals'), { recursive: true });
  writeFileSync(
    join(flowDir, 'config.json'),
    JSON.stringify({ ...repoCfg, pull_hour: 99, review: { ...repoCfg.review, adapter: null, alert_seat: { team: 'main', role: 'ceo' } } }),
  );
  const put = (p) => writeFileSync(join(flowDir, 'proposals', `${p.id}.json`), JSON.stringify(p));
  put(proposal('prp_noisy', 'pr_open', { branch: 'flowweb/site-fix-noisy', pr_number: 7, pr_url: 'https://github.com/example/site/pull/7', built_by: 'claude', base_commit: mainBefore }));
  put(proposal('prp_clean', 'pr_open', { branch: 'flowweb/site-fix-clean', pr_number: 8, pr_url: 'https://github.com/example/site/pull/8', built_by: 'codex' }));
  put(proposal('prp_who', 'pr_open', { branch: 'flowweb/site-fix-clean', pr_number: 9, pr_url: 'https://github.com/example/site/pull/9' }));
  put(proposal('prp_wait', 'waiting'));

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
    const todos = async () => (await http(port, 'GET', '/v1/office', token)).body.match(/"name":"Fix PR review: [^"]*/g) ?? [];
    const comments = (n) => ghCalls().filter((a) => a[1]?.endsWith(`/issues/${n}/comments`));

    // ---- 1. token and state -----------------------------------------------------------------------------------
    const nope = await http(port, 'POST', `${base}/proposals/prp_noisy/review`, null);
    if (nope.status === 404 || nope.status === 405) missing(`POST ${base}/proposals/{id}/review answered ${nope.status} (no review route)`);
    check(nope.status === 401, `a review without the token answered ${nope.status}`);
    const waiting = await http(port, 'POST', `${base}/proposals/prp_wait/review`, token);
    check(waiting.status === 409, `reviewing a waiting proposal answered ${waiting.status}, want 409`);

    // ---- 2. an objection ----------------------------------------------------------------------------------------
    const r = await http(port, 'POST', `${base}/proposals/prp_noisy/review`, token);
    check(r.status === 200, `the review answered ${r.status}: ${r.body.slice(0, 300)}`);
    const rv = json(r)?.data?.review;
    check(rv?.state === 'object' && typeof rv.vendor === 'string' && rv.concerns?.length >= 1, `the review: ${JSON.stringify(rv)}`);
    check(rv.comment_url === 'https://github.com/example/site/pull/7#issuecomment-1', `the comment url: ${rv.comment_url}`);
    const c7 = comments(7);
    check(c7.length === 1, `pull 7 got ${c7.length} comments, want 1`);
    const body7 = c7[0].find((x) => typeof x === 'string' && x.startsWith('body=')) ?? '';
    check(/objects/.test(body7) && body7.includes(rv.concerns[0]), `the comment on pull 7: ${body7.slice(0, 300)}`);
    const stored = JSON.parse(readFileSync(join(flowDir, 'proposals', 'prp_noisy.json'), 'utf8'));
    check(stored.review?.state === 'object' && stored.state === 'pr_open', `the stored proposal: ${JSON.stringify(stored).slice(0, 300)}`);
    const t1 = await todos();
    check(t1.length === 1 && t1[0].includes('objects'), `to-dos after an objection: ${JSON.stringify(t1)}`);
    const rdir = join(flowDir, 'reviews', 'prp_noisy', 'site');
    check(!existsSync(rdir) || readdirSync(rdir).length === 0, 'the review checkout was left behind');

    // ---- 3. a concurrence ---------------------------------------------------------------------------------------
    const ok = await http(port, 'POST', `${base}/proposals/prp_clean/review`, token);
    check(ok.status === 200, `the second review answered ${ok.status}: ${ok.body.slice(0, 300)}`);
    check(json(ok)?.data?.review?.state === 'concur', `the clean review: ${JSON.stringify(json(ok)?.data?.review)}`);
    check(comments(8).length === 1, `pull 8 got ${comments(8).length} comments, want 1`);
    check((await todos()).length === 1, 'a concurrence made a to-do');

    // ---- 4. no known builder --------------------------------------------------------------------------------------
    const who = await http(port, 'POST', `${base}/proposals/prp_who/review`, token);
    check(who.status === 200 && json(who)?.data?.review?.state === 'skipped', `an unknown builder: ${who.status} ${who.body.slice(0, 200)}`);
    check(comments(9).length === 0, 'a skipped review commented');

    // ---- 5. never approves or merges ------------------------------------------------------------------------------
    check(g(origin, 'rev-parse', 'main') === mainBefore, 'main moved: something was merged');
    const bad = ghCalls().find((a) => a.some((x) => typeof x === 'string' && (/\/merge\b|\/reviews\b/.test(x) || x === 'event=APPROVE')));
    check(!bad, `a gh call approves or merges: ${JSON.stringify(bad)}`);
  } finally {
    for (const k of kids) if (k.exitCode === null) await killAndWait(k, 'SIGKILL');
  }
});
