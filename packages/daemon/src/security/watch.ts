// FW-C-276: the Security officer's read. Every few hours fwd gathers the open security findings for the sites
// it looks after into one list: Aikido (the read-only key behind crd_aikido, FW-C-255) and, for each repository
// in the config, GitHub's Dependabot and code scanning alerts through the gh CLI fwd already uses for fix PRs.
// It writes $FW_HOME/security/reading.json, ranked critical first, and when a read finds a critical or high
// finding it has not seen before, it raises one system.health_degraded event and gives the alert seat (the
// Security officer) one to-do that runs. It only reads: no alert is dismissed and nothing is changed on GitHub.
// When every source fails the reading is left as it was, so an outage never reads as "no findings".
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Writer } from '@fw/eventlog';
import { writeJsonAtomic } from '../flows/neighborhood-admin.ts';
import { loadConfig } from '../flows/site-improvement.ts';
import { inside } from '../fs-inside.ts';
import { changeTask } from '../office/tasks.ts';
import { execArgv } from '../runtime/exec.ts';
import { FindingsError, securityFindings } from './findings.ts';

export interface SecurityConfig {
  repos: string[];
  every_hours: number;
  alert_seat: { team: string; role: string } | null;
  /** The gh account to read alerts as, when the Mac's active gh account is another one (FW-C-280). */
  gh_user: string | null;
}

export type Level = 'critical' | 'high' | 'medium' | 'low';

export interface SecurityFinding {
  id: string;
  source: 'aikido' | 'dependabot' | 'code_scanning';
  severity: Level;
  title: string;
  where: string;
  url: string;
}

export interface SourceRead {
  ok: boolean;
  at: string;
  error?: string;
  skipped?: string;
}

export interface SecurityReading {
  at: string;
  sources: Record<string, SourceRead>;
  counts: Record<Level, number>;
  findings: SecurityFinding[];
}

const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const SEAT = /^[a-z0-9][a-z0-9-]{0,39}$/;
const GH_USER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const RANK: Record<Level, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const MAX_FINDINGS = 200;
const MAX_KNOWN = 2_000;
const clip = (s: unknown, n: number) =>
  typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : '';

export const securityDir = (fwHome: string) => join(fwHome, 'security');

export function securityConfig(cfg: unknown): SecurityConfig | null {
  const s = (cfg as { security?: Record<string, unknown> } | null)?.security;
  if (!s || typeof s !== 'object') return null;
  const repos = Array.isArray(s.repos)
    ? s.repos.filter((r): r is string => typeof r === 'string' && REPO.test(r))
    : [];
  const seat = s.alert_seat as { team?: unknown; role?: unknown } | null | undefined;
  const hours = s.every_hours;
  const ghUser = typeof s.gh_user === 'string' && GH_USER.test(s.gh_user) ? s.gh_user : null;
  return {
    repos: repos.slice(0, 10),
    every_hours:
      typeof hours === 'number' && Number.isInteger(hours) && hours >= 1 && hours <= 168 ? hours : 6,
    alert_seat:
      seat &&
      typeof seat.team === 'string' &&
      typeof seat.role === 'string' &&
      SEAT.test(seat.team) &&
      SEAT.test(seat.role)
        ? { team: seat.team, role: seat.role }
        : null,
    gh_user: ghUser,
  };
}

function readJson<T>(p: string): T | null {
  try {
    return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : null;
  } catch {
    return null;
  }
}

export const readReading = (fwHome: string) =>
  readJson<SecurityReading>(inside(securityDir(fwHome), 'reading.json'));

export function securityDue(fwHome: string, s: SecurityConfig, now: Date): boolean {
  const at = Date.parse(readReading(fwHome)?.at ?? '');
  return !Number.isFinite(at) || now.getTime() - at >= s.every_hours * 3_600_000;
}

const level = (x: unknown): Level | null => {
  const v = String(x ?? '').toLowerCase();
  if (v === 'critical' || v === 'high' || v === 'medium' || v === 'low') return v;
  if (v === 'moderate' || v === 'warning') return 'medium';
  if (v === 'error') return 'high';
  if (v === 'note') return 'low';
  return null;
};

async function ghList(env: NodeJS.ProcessEnv, path: string): Promise<unknown[]> {
  const bin = env.FW_GH_BIN || 'gh';
  const res = await execArgv(bin, ['api', path], { env, timeoutMs: 60_000 });
  if (res.code !== 0) {
    const why = (res.stderr || res.stdout).trim().split('\n')[0]?.slice(0, 200) ?? '';
    throw new Error(`${bin} api exited ${res.code}: ${why}`);
  }
  const v = JSON.parse(res.stdout) as unknown;
  if (!Array.isArray(v)) throw new Error('gh api answered something other than a list');
  return v;
}

/**
 * The environment gh reads alerts with. With gh_user set, gh is asked for that signed-in account's token and
 * runs with it as GH_TOKEN, so the alerts are read as the repos' owner whichever account is active. The token
 * stays in this process's memory and is never written or logged.
 */
const INHERITED_GH_TOKENS = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'];

async function ghEnv(env: NodeJS.ProcessEnv, user: string | null): Promise<NodeJS.ProcessEnv> {
  if (!user) return env;
  const bin = env.FW_GH_BIN || 'gh';
  // gh answers `auth token` with an inherited token whatever account is asked for, so the lookup runs without them.
  const lookupEnv = { ...env };
  for (const k of INHERITED_GH_TOKENS) delete lookupEnv[k];
  const res = await execArgv(bin, ['auth', 'token', '--user', user], { env: lookupEnv, timeoutMs: 30_000 });
  const token = res.code === 0 ? res.stdout.trim() : '';
  if (!token || /\s/.test(token)) {
    throw new Error(`gh has no signed-in account ${user} (run gh auth login for it)`);
  }
  return { ...env, GH_TOKEN: token };
}

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});

function fromDependabot(repo: string, list: unknown[]): SecurityFinding[] {
  return list.flatMap((raw) => {
    const a = obj(raw);
    const adv = obj(a.security_advisory);
    const sev = level(adv.severity ?? obj(a.security_vulnerability).severity);
    if (!sev || typeof a.number !== 'number') return [];
    const pkg = clip(obj(obj(a.dependency).package).name, 100);
    return [
      {
        id: `dependabot:${repo}#${a.number}`,
        source: 'dependabot' as const,
        severity: sev,
        title: clip(`${pkg ? `${pkg}: ` : ''}${clip(adv.summary, 200)}`, 240),
        where: `${repo} ${clip(obj(a.dependency).manifest_path, 120)}`.trim(),
        url: clip(a.html_url, 300),
      },
    ];
  });
}

function fromCodeScanning(repo: string, list: unknown[]): SecurityFinding[] {
  return list.flatMap((raw) => {
    const a = obj(raw);
    const rule = obj(a.rule);
    const sev = level(rule.security_severity_level ?? rule.severity);
    if (!sev || typeof a.number !== 'number') return [];
    const path = clip(obj(obj(a.most_recent_instance).location).path, 160);
    return [
      {
        id: `code_scanning:${repo}#${a.number}`,
        source: 'code_scanning' as const,
        severity: sev,
        title: clip(rule.description ?? rule.name, 240),
        where: `${repo}${path ? ` ${path}` : ''}`,
        url: clip(a.html_url, 300),
      },
    ];
  });
}

export interface ReadResult {
  ok: boolean;
  reading: SecurityReading | null;
  new_urgent: SecurityFinding[];
  tasks: string[];
}

/** One read of every source. Answers ok false, and writes no reading, when no source could be read. */
export async function runSecurityRead(o: {
  repoRoot: string;
  fwHome: string;
  writer?: Writer;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}): Promise<ReadResult> {
  const now = o.now ?? new Date();
  const env = o.env ?? process.env;
  const s = securityConfig(loadConfig(o.repoRoot, o.fwHome));
  if (!s) return { ok: false, reading: null, new_urgent: [], tasks: [] };
  const at = now.toISOString();
  const sources: Record<string, SourceRead> = {};
  const findings: SecurityFinding[] = [];

  try {
    const sum = await securityFindings({ fwHome: o.fwHome, env, now: () => now });
    sources.aikido = { ok: true, at };
    for (const f of sum.top) {
      const sev = level(f.severity);
      if (sev)
        findings.push({
          id: `aikido:${f.id}`,
          source: 'aikido',
          severity: sev,
          title: clip(f.title, 240),
          where: 'Aikido',
          url: clip(f.url, 300),
        });
    }
  } catch (e) {
    sources.aikido =
      e instanceof FindingsError && e.status === 404
        ? { ok: false, at, skipped: 'no Aikido key here' }
        : { ok: false, at, error: clip((e as Error)?.message ?? e, 200) };
  }
  let gh: NodeJS.ProcessEnv | null = null;
  let ghError = '';
  try {
    gh = await ghEnv(env, s.gh_user);
  } catch (e) {
    ghError = clip((e as Error)?.message ?? e, 200);
  }
  for (const repo of s.repos) {
    for (const [kind, path, map] of [
      ['dependabot', `repos/${repo}/dependabot/alerts?state=open&per_page=100`, fromDependabot],
      ['code_scanning', `repos/${repo}/code-scanning/alerts?state=open&per_page=100`, fromCodeScanning],
    ] as const) {
      const key = `${kind}:${repo}`;
      if (!gh) {
        sources[key] = { ok: false, at, error: ghError };
        continue;
      }
      try {
        findings.push(...map(repo, await ghList(gh, path)));
        sources[key] = { ok: true, at };
      } catch (e) {
        sources[key] = { ok: false, at, error: clip((e as Error)?.message ?? e, 200) };
      }
    }
  }
  if (!Object.values(sources).some((x) => x.ok)) {
    writeJsonAtomic(join(securityDir(o.fwHome), 'last-failure.json'), { at, sources });
    return { ok: false, reading: null, new_urgent: [], tasks: [] };
  }

  findings.sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.id.localeCompare(b.id));
  const counts: Record<Level, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of findings) counts[f.severity]++;
  const reading: SecurityReading = { at, sources, counts, findings: findings.slice(0, MAX_FINDINGS) };

  const knownPath = inside(securityDir(o.fwHome), 'known.json');
  const known = new Set(readJson<{ ids?: string[] }>(knownPath)?.ids ?? []);
  const new_urgent = findings.filter(
    (f) => (f.severity === 'critical' || f.severity === 'high') && !known.has(f.id),
  );
  const tasks: string[] = [];
  if (new_urgent.length && o.writer) {
    const first = new_urgent[0] as SecurityFinding;
    const name =
      new_urgent.length === 1
        ? `Security: new ${first.severity} finding, ${first.title}`
        : `Security: ${new_urgent.length} new critical or high findings, starting with ${first.title}`;
    try {
      o.writer.appendEvent({
        type: 'system.health_degraded',
        actor_kind: 'system',
        actor_id: 'fw.security_watch',
        payload: { component: 'security_watch', new_urgent: new_urgent.length, detail: name.slice(0, 300) },
      });
    } catch {
      /* the store is closing */
    }
    if (s.alert_seat) {
      try {
        const { task } = changeTask(o.writer, s.alert_seat.team, s.alert_seat.role, {
          name: name.slice(0, 200),
          run: true,
        });
        if (task) tasks.push(task.id);
      } catch {
        /* a full to-do list: the findings still show in the reading and the briefing */
      }
    }
  }
  for (const f of findings) known.add(f.id);
  writeJsonAtomic(join(securityDir(o.fwHome), 'reading.json'), reading);
  writeJsonAtomic(knownPath, { ids: [...known].slice(-MAX_KNOWN) });
  return { ok: true, reading, new_urgent, tasks };
}
