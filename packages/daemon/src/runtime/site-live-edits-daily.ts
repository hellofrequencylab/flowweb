// FW-C-199: the live-edit catch, once a day for every connected site.
//
// After the daily snapshot (FW-C-178) has saved a site's live files, this compares that snapshot
// with the site's repository and raises any difference as one pull request (catchLiveEdits,
// FW-C-179). It reads the snapshot, so the platform is read once a day and never written. The
// repository is the bare mirror FlowWeb keeps under $FW_HOME/cache/site-repos/<project>.git unless the
// caller names a checkout.
//
//   $FW_HOME/sites/<site_id>/live-edits/<YYYY-MM-DD>.json   what that day's check found
//
// A day with a record is not checked again. A failed check writes no record, so the next pass
// retries it, and each failure is one system.health_degraded event.
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Writer } from '@fw/eventlog';
import { readSites, type SiteConnection } from '@fw/ledger';
import type { GitHost } from '../edge-git/port.ts';
import { resolveGitHost } from '../pipeline/run-start.ts';
import { git } from './exec.ts';
import { catchLiveEdits, type LiveEdits } from './site-live-edits.ts';
import { listSiteSnapshots, readSiteSnapshot } from './site-snapshot.ts';

export interface DailyLiveEditResult {
  site_id: string;
  day: string;
  /** none: live matches the record. raised: a pull request was opened. known: already raised. */
  outcome: 'none' | 'raised' | 'known' | 'no_repo' | 'failed';
  edits?: LiveEdits;
  branch?: string | null;
  pr_url?: string;
  skipped?: string[];
  error?: string;
}

export interface DailyLiveEditOptions {
  /** The sites to check, by project id. Default: every connected site. */
  connections?: Readonly<Record<string, SiteConnection>>;
  now?: Date;
  env?: NodeJS.ProcessEnv;
  /** A checkout of a site's repository to use instead of the mirror. */
  repoDirOf?: (siteId: string) => string | undefined;
  /** The record branch. Default: the mirror's default branch, or main for a named checkout. */
  base?: string;
  /** For tests: the git host instead of resolving one from the repository's origin. */
  gitHost?: GitHost;
}

/**
 * The bare mirror of a site's repository, cloned on first use and brought up to date on every call.
 * Same place and same commands as the Propose step, so the two share one mirror. It lives under
 * cache/, which backups skip: it can always be cloned again. An address that carries a user name
 * or token is refused, so no credential is ever written into the mirror's config.
 */
async function repoMirror(home: string, siteId: string, repoUrl: string): Promise<string> {
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/]*@/i.test(repoUrl))
    throw new Error('the repository address carries a user name or token; connect it again without one');
  const parent = join(home, 'cache', 'site-repos');
  const dir = join(parent, `${siteId}.git`);
  if (!existsSync(dir)) {
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    await git(parent, ['clone', '--quiet', '--bare', '--', repoUrl, dir]);
  } else await git(dir, ['fetch', '--quiet', 'origin', '+refs/heads/*:refs/heads/*']);
  return dir;
}

export async function runDailyLiveEditCatch(
  home: string,
  writer: Writer,
  opts: DailyLiveEditOptions = {},
): Promise<DailyLiveEditResult[]> {
  const day = (opts.now ?? new Date()).toISOString().slice(0, 10);
  const env = opts.env ?? process.env;
  const out: DailyLiveEditResult[] = [];
  for (const [site_id, c] of Object.entries(opts.connections ?? readSites(writer))) {
    try {
      // Only after today's snapshot exists, and only once for it.
      if (!listSiteSnapshots(home, site_id).includes(day)) continue;
      const dir = join(home, 'sites', site_id, 'live-edits');
      const record = join(dir, `${day}.json`);
      if (existsSync(record)) continue;
      const named = opts.repoDirOf?.(site_id);
      if (!named && !c.repo_url) {
        out.push({ site_id, day, outcome: 'no_repo' });
        continue;
      }
      const { snapshot, files } = readSiteSnapshot(home, site_id, day);
      const repoDir = named ? resolve(named) : await repoMirror(home, site_id, c.repo_url as string);
      const base = opts.base ?? (named ? 'main' : await git(repoDir, ['symbolic-ref', '--short', 'HEAD']));
      const r = await catchLiveEdits({
        live: files,
        siteName: c.site,
        repoDir,
        base,
        host: opts.gitHost ?? resolveGitHost(env.FW_GIT_HOST, repoDir, env),
      });
      const result: DailyLiveEditResult = {
        site_id,
        day,
        outcome: r.opened ? 'raised' : r.pr ? 'known' : 'none',
        edits: r.edits,
        branch: r.branch,
        ...(r.pr ? { pr_url: r.pr.url } : {}),
        skipped: r.skipped,
      };
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const part = `${record}.${process.pid}.part`;
      writeFileSync(
        part,
        `${JSON.stringify({ format: 1, ...result, content_hash: snapshot.content_hash, base }, null, 2)}\n`,
        { mode: 0o600 },
      );
      renameSync(part, record);
      if (r.opened)
        writer.appendEvent({
          type: 'reconciler.drift_detected',
          actor_kind: 'system',
          actor_id: 'fw.site_live_edits',
          payload: {
            kind: 'site_live_edit',
            site_id,
            day,
            changed: r.edits.changed.length,
            added: r.edits.added.length,
            removed: r.edits.removed.length,
            branch: r.branch,
            pr_url: r.pr?.url ?? null,
          },
        });
      if (r.skipped.length)
        writer.appendEvent({
          type: 'system.health_degraded',
          actor_kind: 'system',
          actor_id: 'fw.site_live_edits',
          payload: {
            component: 'site_live_edits',
            site_id,
            day,
            detail: `left out ${r.skipped.length} live file(s) with unsafe paths`,
          },
        });
      out.push(result);
    } catch (e) {
      const error = (e as Error)?.message ?? String(e);
      writer.appendEvent({
        type: 'system.health_degraded',
        actor_kind: 'system',
        actor_id: 'fw.site_live_edits',
        payload: { component: 'site_live_edits', site_id: String(site_id), day, detail: error },
      });
      out.push({ site_id, day, outcome: 'failed', error });
    }
  }
  return out;
}
