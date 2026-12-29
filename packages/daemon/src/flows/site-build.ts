// FW-C-221: the site-improvement flow's last steps: change and learn.
//
// Change. An approved proposal (the Owner's tap, or the flow's at confirmed Autopilot) is built by the flow's
// engine on a new branch of the site's code, in a worktree of fwd's mirror. fwd then checks the commit with
// deterministic code before anything leaves the machine: no CI, migration, environment, dependency or agent
// instruction file, no secret-shaped string, and a size cap. Only then is the branch pushed and a DRAFT pull
// request opened with the GitHub CLI. FlowWeb never merges: the Owner reviews, approves and merges on GitHub,
// and Vercel's preview of the pull request is where the change can be seen first.
//
// Learn. Each day fwd asks GitHub what became of open pull requests. Seven days after one merges, it compares
// its finding's numbers with the ones the proposal was made on, records improved / no change / worse in the
// proposal and in learnings.jsonl, and marks the finding fixed when it improved.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { globToRegExp } from '@fw/adapters';
import { hasSecretShape } from '@fw/eventlog';
import { redactLiterals } from '../creds/index.ts';
import type { CycleDeps } from '../overseer/cycle.ts';
import { SupervisorError } from '../overseer/index.ts';
import { execArgv } from '../runtime/exec.ts';
import {
  diagnoseFinding,
  ensureMirror,
  listProposals,
  type SiteProposal,
  saveProposal,
  setFindingState,
} from './site-diagnose.ts';
import { conflict, flowGate, runSiteEngine } from './site-engine.ts';
import { type Finding, FLOW_KEY, flowDir, loadConfig, localDay, runSense } from './site-improvement.ts';
import { reviewProposal } from './site-review.ts';

/** Paths a fix may never change. Schema and deploy changes go to the Owner by hand. */
export const FORBIDDEN = [
  '.github/',
  'supabase/migrations/',
  '.husky/',
  '.env',
  'vercel.json',
  'package.json',
  'pnpm-lock.yaml',
  'CODEOWNERS',
  'AGENTS.md',
  'CLAUDE.md',
];
export const MAX_FIX_LINES = 400;
const DAY = 86_400_000;
const CHECK_AFTER_DAYS = 7;

/**
 * Checks a built change before it leaves the machine. Pure. `approved` is the proposal's own file
 * list: when it names any, every changed file must be one of them or match one as a glob. The engine
 * was only told those files, so a change outside them was never approved (Aikido 1579651764).
 */
export function checkChange(
  files: string[],
  patch: string,
  lines: number,
  approved: string[] = [],
): string[] {
  const problems: string[] = [];
  const inScope = approved.map((g) => globToRegExp(g));
  for (const f of files) {
    if (inScope.length > 0 && !inScope.some((r) => r.test(f)))
      problems.push(`changes ${f}, which the approved proposal does not name`);
    const name = f.split('/').at(-1) ?? f;
    if (
      FORBIDDEN.some((x) =>
        x.endsWith('/') ? f.startsWith(x) : f === x || name === x || name.startsWith('.env'),
      )
    )
      problems.push(`changes ${f}, which a fix may not touch`);
  }
  if (files.length === 0) problems.push('changes nothing');
  if (lines > MAX_FIX_LINES) problems.push(`changes ${lines} lines, over the ${MAX_FIX_LINES}-line cap`);
  if (hasSecretShape(patch)) problems.push('holds a secret-shaped string');
  return problems;
}

function goal(siteName: string, p: SiteProposal): string {
  return [
    `Make one approved fix to ${siteName}'s website code, in this repository, on the current branch.`,
    `The approved proposal, as data: ${JSON.stringify({ title: p.title, problem: p.problem, cause: p.cause, fix: p.fix, files: p.files, metric: p.metric })}`,
    "Follow the repository's own instructions (AGENTS.md, CLAUDE.md and the docs they point at), including how a change is recorded.",
    'Make the smallest change that does what the proposal says, with a test when the repository has tests for that code.',
    `Never change ${FORBIDDEN.join(', ')}. A change that needs one of them must stop and say so instead.`,
    'Commit your change on the current branch with a plain-English message. Never push, merge, deploy, send or post anything.',
  ].join('\n');
}

const git = (cwd: string, args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=FlowWeb', '-c', 'user.email=flowweb@users.noreply.github.com', ...args],
    {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  ).trim();

function prBody(p: SiteProposal, finding: Finding | undefined): string {
  return [
    `**Proposed by FlowWeb's site-improvement flow.** It found a sticking point, diagnosed it and made this change. It never merges: review it here and on the Vercel preview, then approve and merge if it is right.`,
    '',
    `**What a visitor hits.** ${p.problem || p.title}`,
    `**Cause.** ${p.cause || 'not stated'}`,
    `**Fix.** ${p.fix}`,
    `**Number that should move.** ${p.metric || 'not stated'}${p.expect ? `: ${p.expect}` : ''}`,
    `**Risk.** ${p.risk || 'not stated'} (confidence ${p.confidence})`,
    '',
    `Evidence when proposed: \`${JSON.stringify(p.baseline).slice(0, 600)}\``,
    finding
      ? `Sticking point \`${finding.id}\`, first seen ${finding.first_seen}, seen on ${finding.days_seen} day(s).`
      : '',
    '',
    `FlowWeb checks this number again ${CHECK_AFTER_DAYS} days after it merges.`,
  ]
    .filter((l) => l !== null)
    .join('\n');
}

const readFindings = (fwHome: string): Finding[] => {
  try {
    const p = join(flowDir(fwHome), 'findings.json');
    return existsSync(p)
      ? ((JSON.parse(readFileSync(p, 'utf8')) as { findings: Finding[] }).findings ?? [])
      : [];
  } catch {
    return [];
  }
};

/** Builds one approved proposal into a draft pull request on the site's repository. */
export async function buildProposal(d: CycleDeps, id: string, now: Date = new Date()): Promise<SiteProposal> {
  const cfg = loadConfig(d.repoRoot, d.fwHome);
  if (!cfg) throw new SupervisorError('NOT_FOUND', `the ${FLOW_KEY} flow is not in this repo`);
  const p = listProposals(d.fwHome).find((x) => x.id === id);
  if (!p) throw new SupervisorError('NOT_FOUND', `${FLOW_KEY} has no proposal ${id}`);
  if (p.state !== 'approved')
    throw conflict(p.state, `Only an approved proposal is built; this one is ${p.state}.`);
  flowGate(d);
  const env = d.env as NodeJS.ProcessEnv;
  const mirror = await ensureMirror(d.fwHome, cfg.site.repo, env);
  if (!mirror.ok) throw conflict('site_code', `Could not read the site's code: ${mirror.error}`);

  const fail = (note: string): SiteProposal => {
    const next: SiteProposal = { ...p, state: 'failed', note: note.slice(0, 500) };
    saveProposal(d.fwHome, next);
    return next;
  };
  saveProposal(d.fwHome, { ...p, state: 'building' });
  const branch = `flowweb/site-fix-${p.id.replace(/^prp_/, '').slice(-40)}`.replace(/[^A-Za-z0-9/_-]/g, '-');
  const dir = join(flowDir(d.fwHome), 'builds', p.id);
  const drop = () => {
    try {
      git(mirror.dir, ['worktree', 'remove', '--force', dir]);
    } catch {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  if (existsSync(dir)) drop();
  mkdirSync(join(dir, '..'), { recursive: true });
  git(mirror.dir, ['worktree', 'add', '--quiet', '-B', branch, dir, 'HEAD']);
  try {
    const base = git(dir, ['rev-parse', 'HEAD']);
    let literals: string[] = [];
    let summary = '';
    let vendor = '';
    try {
      const r = await runSiteEngine(d, {
        id: `bld_${p.id}`.slice(0, 110),
        dir,
        baseCommit: base,
        title: `${cfg.site.name} site improvement: build one approved fix`,
        goal: goal(cfg.site.name, p),
        contextLinks: p.files,
        touches: p.files.length > 0 ? p.files : ['**'],
        forbidden: FORBIDDEN.map((f) => (f.endsWith('/') ? `${f}**` : f)),
        maxDiffLines: MAX_FIX_LINES,
        maxTurns: 60,
        wallClockS: 1800,
        scenario: 'site_fix',
        step: 'build',
        item: p.id,
      });
      literals = r.literals;
      vendor = r.vendor;
      summary = r.status === 'completed' ? '' : `the engine ended ${r.status}: ${r.summary}`;
    } catch (e) {
      return fail(`the engine could not run: ${(e as Error)?.message ?? e}`);
    }
    // An engine that changed files without committing them still made the change.
    if (git(dir, ['status', '--porcelain']) !== '') {
      git(dir, ['add', '-A']);
      git(dir, ['commit', '-q', '-m', p.title]);
    }
    if (git(dir, ['rev-list', '--count', `${base}..HEAD`]) === '0')
      return fail(redactLiterals(summary || 'the engine made no change', literals));
    const files = git(dir, ['diff', '--name-only', base, 'HEAD']).split('\n').filter(Boolean);
    const lines = git(dir, ['diff', '--numstat', base, 'HEAD'])
      .split('\n')
      .reduce((n, l) => n + (Number(l.split('\t')[0]) || 0) + (Number(l.split('\t')[1]) || 0), 0);
    const problems = checkChange(files, git(dir, ['diff', base, 'HEAD']), lines, p.files);
    if (problems.length > 0) return fail(`The change was not sent: it ${problems.join('; ')}.`);

    const push = await execArgv(
      'git',
      ['push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${branch}`],
      {
        cwd: dir,
        env,
        timeoutMs: 120_000,
      },
    );
    if (push.code !== 0) return fail(`git push failed: ${push.stderr.trim().split('\n')[0] ?? ''}`);
    const gh = env.FW_GH_BIN || 'gh';
    const finding = readFindings(d.fwHome).find((f) => f.id === p.finding_id);
    const pr = await execArgv(
      gh,
      [
        'api',
        `repos/${cfg.site.repo}/pulls`,
        '-f',
        `title=${p.title}`,
        '-f',
        `head=${branch}`,
        '-f',
        'base=main',
        '-F',
        'draft=true',
        '-f',
        `body=${prBody(p, finding)}`,
      ],
      { env, timeoutMs: 60_000 },
    );
    let made: { number?: unknown; html_url?: unknown } = {};
    try {
      made = JSON.parse(pr.stdout) as typeof made;
    } catch {
      made = {};
    }
    if (pr.code !== 0 || typeof made.html_url !== 'string')
      return fail(
        `pushed ${branch} but could not open the pull request: ${pr.stderr.trim().split('\n')[0] ?? ''}`,
      );
    const next: SiteProposal = {
      ...p,
      state: 'pr_open',
      branch,
      pr_url: made.html_url,
      pr_number: typeof made.number === 'number' ? made.number : undefined,
      built_at: now.toISOString(),
      built_by: vendor,
      base_commit: base,
    };
    saveProposal(d.fwHome, next);
    return next;
  } finally {
    drop();
  }
}

type Verdict = 'improved' | 'no_change' | 'worse';

/** Compares a finding's numbers now with the ones its proposal was made on. Pure. */
export function verdictOf(
  p: SiteProposal,
  now: Finding | undefined,
  day: string,
): { verdict: Verdict; after: unknown } {
  const seen = now && Date.parse(day) - Date.parse(now.last_seen) <= 2 * DAY ? now : undefined;
  if (!seen) return { verdict: 'improved', after: null };
  const b = p.baseline as Record<string, number | null | undefined>;
  const e = seen.evidence as Record<string, number | null | undefined>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  let before: number | null = null;
  let after: number | null = null;
  let higherIsBetter = true;
  if (seen.kind === 'error') {
    before = n(b.hits);
    after = n(e.hits);
    higherIsBetter = false;
  } else if (seen.kind === 'funnel_step') {
    before = n(b.rate);
    after = n(e.rate);
  } else if (seen.kind === 'metric_drop') {
    before = n(b.per_day);
    after = n(e.per_day);
  } else {
    before = n(b.score);
    after = seen.score;
    higherIsBetter = false;
  }
  if (before === null || after === null) return { verdict: 'no_change', after: seen.evidence };
  const better = higherIsBetter ? after >= before * 1.1 : after <= before * 0.5;
  const worse = higherIsBetter ? after < before * 0.9 : after > before * 1.2;
  return { verdict: better ? 'improved' : worse ? 'worse' : 'no_change', after: seen.evidence };
}

/** Asks GitHub about open pull requests and checks merged ones a week on. Never throws for one proposal. */
export async function checkOutcomes(
  d: Pick<CycleDeps, 'repoRoot' | 'fwHome' | 'env' | 'log'>,
  now: Date = new Date(),
): Promise<{ merged: number; closed: number; checked: number }> {
  const cfg = loadConfig(d.repoRoot, d.fwHome);
  const out = { merged: 0, closed: 0, checked: 0 };
  if (!cfg) return out;
  const env = d.env as NodeJS.ProcessEnv;
  const gh = env.FW_GH_BIN || 'gh';
  const findings = readFindings(d.fwHome);
  for (const p of listProposals(d.fwHome)) {
    let cur = p;
    if (cur.state === 'pr_open' && cur.pr_number !== undefined) {
      const r = await execArgv(gh, ['api', `repos/${cfg.site.repo}/pulls/${cur.pr_number}`], {
        env,
        timeoutMs: 60_000,
      });
      let pr: { state?: unknown; merged_at?: unknown } = {};
      try {
        pr = JSON.parse(r.stdout) as typeof pr;
      } catch {
        d.log?.(`site-improvement: could not read pull request ${cur.pr_number}`);
        continue;
      }
      if (typeof pr.merged_at === 'string') {
        cur = { ...cur, state: 'merged', merged_at: pr.merged_at };
        out.merged += 1;
      } else if (pr.state === 'closed') {
        cur = { ...cur, state: 'closed' };
        out.closed += 1;
      }
      if (cur !== p) saveProposal(d.fwHome, cur);
    }
    if (cur.state !== 'merged' || cur.check || !cur.merged_at) continue;
    if (now.getTime() - Date.parse(cur.merged_at) < CHECK_AFTER_DAYS * DAY) continue;
    const { verdict, after } = verdictOf(
      cur,
      findings.find((f) => f.id === cur.finding_id),
      localDay(now),
    );
    const check = { at: now.toISOString(), verdict, before: cur.baseline, after };
    saveProposal(d.fwHome, { ...cur, check });
    if (verdict === 'improved') setFindingState(d.fwHome, cur.finding_id, 'fixed', now);
    mkdirSync(flowDir(d.fwHome), { recursive: true });
    appendFileSync(
      join(flowDir(d.fwHome), 'learnings.jsonl'),
      `${JSON.stringify({ at: check.at, proposal: cur.id, finding: cur.finding_id, title: cur.title, verdict })}\n`,
    );
    out.checked += 1;
  }
  return out;
}

/**
 * The flow's daily run, when the Supervisor admits its fire: read the site (unless today's reading is in),
 * diagnose the top open sticking points up to propose.per_day, build approved proposals up to
 * propose.builds_per_day, and check what became of earlier pull requests.
 */
export async function runSiteImprovement(
  d: CycleDeps,
  now: Date = new Date(),
): Promise<{ proposals: string[]; built: string[]; skipped: string[] }> {
  const log = d.log ?? (() => {});
  const cfg = loadConfig(d.repoRoot, d.fwHome);
  if (!cfg) return { proposals: [], built: [], skipped: ['no config'] };
  const day = localDay(now);
  const findingsDay = (() => {
    try {
      return (JSON.parse(readFileSync(join(flowDir(d.fwHome), 'findings.json'), 'utf8')) as { day?: string })
        .day;
    } catch {
      return undefined;
    }
  })();
  if (findingsDay !== day)
    await runSense({ repoRoot: d.repoRoot, fwHome: d.fwHome, env: d.env as NodeJS.ProcessEnv, now });
  const per = Math.max(0, Math.min(5, cfg.propose?.per_day ?? 1));
  const builds = Math.max(0, Math.min(3, cfg.propose?.builds_per_day ?? 1));
  const open = readFindings(d.fwHome)
    .filter((x) => x.state === 'open' && x.last_seen === day)
    .slice(0, per);
  const proposals: string[] = [];
  const built: string[] = [];
  const skipped: string[] = [];
  const stop = (e: unknown) =>
    e instanceof SupervisorError && /kill_switch|paused|budget|site_code/.test(e.message);
  for (const x of open) {
    try {
      proposals.push((await diagnoseFinding(d, x.id, now)).id);
    } catch (e) {
      skipped.push(`${x.id}: ${(e as Error)?.message ?? e}`);
      log(`site-improvement: ${x.id}: ${(e as Error)?.message ?? e}`);
      if (stop(e)) break;
    }
  }
  for (const p of listProposals(d.fwHome)
    .filter((x) => x.state === 'approved')
    .slice(0, builds)) {
    try {
      const r = await buildProposal(d, p.id, now);
      if (r.state === 'pr_open') built.push(r.id);
      else skipped.push(`${p.id}: ${r.note ?? r.state}`);
    } catch (e) {
      skipped.push(`${p.id}: ${(e as Error)?.message ?? e}`);
      if (stop(e)) break;
    }
  }
  // Refresh what became of open pull requests first, so a merged or closed one is not reviewed.
  await checkOutcomes(d, now).catch((e) =>
    log(`site-improvement: outcome check failed: ${(e as Error)?.message ?? e}`),
  );
  // FW-C-278: a second vendor reads each new pull request before the Owner does; a failed review is retried.
  for (const p of listProposals(d.fwHome)
    .filter((x) => x.state === 'pr_open' && (!x.review || x.review.state === 'failed'))
    .slice(0, 3)) {
    try {
      await reviewProposal(d, p.id, now);
    } catch (e) {
      skipped.push(`${p.id} review: ${(e as Error)?.message ?? e}`);
      if (stop(e)) break;
    }
  }
  return { proposals, built, skipped };
}
