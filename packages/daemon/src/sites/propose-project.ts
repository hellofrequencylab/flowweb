// FW-C-187: Propose for a connected project. `fw site propose` and fwd's proposal routes both land
// here: read the project's site connection, open the site the one guarded way, find the site's
// repository (a checkout the caller names, or a bare mirror FlowWeb keeps under $FW_HOME), and hand
// over to proposeSiteChange. Every proposal and every refusal is appended to the site's propose log.
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SitePlatform } from '@fw/adapters';
import type { SiteConnection } from '@fw/ledger';
import type { GitHost } from '../edge-git/port.ts';
import { resolveGitHost } from '../pipeline/run-start.ts';
import { git } from '../runtime/exec.ts';
import { openConnectedSite } from '../runtime/site-open.ts';
import { listProposals, type ProposeEvent, proposeSiteChange, type SiteProposal } from './propose.ts';

export interface ConnectedProject {
  project_id: string;
  slug: string;
  connection: SiteConnection | null;
}

/** What a caller sends. `copy_id` is the playground copy as it is now; `by` is the person's sign-in id. */
export interface ProposeRequest {
  copy_id: string;
  title: string;
  note?: string;
  by: string;
  name?: string;
  role: string;
  base?: string;
  /** liveBaseHash from the playground's last reset, when the caller has it. */
  expected_live_hash?: string;
}

export interface ProposeForProjectOptions {
  home: string;
  /** A checkout of the site's repository. Only a local caller may name one; default the mirror. */
  repoDir?: string;
  env?: NodeJS.ProcessEnv;
  bin?: string;
  /** For tests: the platform and the git host instead of opening them. */
  platform?: SitePlatform;
  gitHost?: GitHost;
}

const refused = (code: string, message: string) => Object.assign(new Error(message), { code });
const text = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * The bare mirror of a site's repository, cloned on first use and brought up to date on every call.
 * Bare, so there is no working copy to drift. It lives under $FW_HOME/cache, outside the folders a
 * backup carries: it can always be cloned again, and a backup should not grow by a whole repository.
 */
export async function siteRepoMirror(home: string, siteId: string, repoUrl: string): Promise<string> {
  // A password or token inside the address would be saved in the mirror's settings; refuse it.
  if (/^[a-z+]+:\/\/[^/]*@/i.test(repoUrl))
    throw refused('PROPOSE_NO_REPO', 'the repository address must not carry a password or token');
  const dir = join(home, 'cache', 'site-repos', `${siteId}.git`);
  if (!existsSync(dir)) {
    mkdirSync(join(dir, '..'), { recursive: true, mode: 0o700 });
    await git(join(dir, '..'), ['clone', '--quiet', '--bare', '--', repoUrl, dir]);
  } else await git(dir, ['fetch', '--quiet', 'origin', '+refs/heads/*:refs/heads/*']);
  return dir;
}

export const projectProposals = (home: string, p: ConnectedProject): SiteProposal[] =>
  listProposals(home, p.project_id);

export async function proposeForProject(
  p: ConnectedProject,
  body: Record<string, unknown>,
  o: ProposeForProjectOptions,
): Promise<SiteProposal> {
  const log = (e: ProposeEvent) => {
    const dir = join(o.home, 'sites', p.project_id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    appendFileSync(
      join(dir, 'propose-log.jsonl'),
      `${JSON.stringify({ at: new Date().toISOString(), ...e })}\n`,
    );
  };
  const c = p.connection;
  if (!c) throw refused('NOT_FOUND', `${p.slug} has no site (fw site connect ${p.slug} ...)`);
  if (!o.repoDir && !c.repo_url)
    throw refused('PROPOSE_NO_REPO', `${p.slug} has no repository; connect it again with --repo-url`);
  const { site, scrub } = openConnectedSite(c, {
    home: o.home,
    ...(o.bin ? { bin: o.bin } : {}),
    ...(o.platform ? { platform: o.platform } : {}),
  });
  try {
    const cwd = o.repoDir ? resolve(o.repoDir) : await siteRepoMirror(o.home, p.project_id, c.repo_url!);
    const env = o.env ?? process.env;
    const by = text(body.by);
    return await proposeSiteChange({
      site,
      site_id: p.project_id,
      playground_copy_id: text(body.copy_id),
      proposer: { id: by, name: text(body.name) || by, role: text(body.role) },
      title: text(body.title),
      note: text(body.note),
      repo: {
        cwd,
        base: text(body.base) || 'main',
        host: o.gitHost ?? resolveGitHost(env.FW_GIT_HOST, cwd, env),
      },
      fwHome: o.home,
      ...(text(body.expected_live_hash) ? { expected_live_hash: text(body.expected_live_hash) } : {}),
      onEvent: log,
    });
  } catch (e) {
    // The platform's own errors can echo the secret; a refusal keeps its code so the caller can act on it.
    const err = e as Error & { code?: string; checks?: unknown };
    throw Object.assign(new Error(scrub(err.message)), {
      code: err.code ?? 'PROPOSE_FAILED',
      ...(err.checks ? { details: { checks: err.checks } } : {}),
    });
  }
}
