// FW-C-198: what fwd serves for the client page on flowweb.app. The relay calls these with the CLI
// token and mirrors the answers; the hosted site never reaches fwd. One aggregate read (every
// connected site with its live release, playgrounds, proposals and releases) and five writes:
// open a playground, reset it, comment on a proposal, publish a proposal, put a release back.
// Every write goes through the same library pieces the CLI uses (playgrounds, proposals, releases),
// on the site opened the one guarded way. Publishing and undo carry an approval from flowweb.app;
// release.ts checks it against the policy, and the guard checks the copy again before it goes live.
// Platform errors are scrubbed of the secret before they leave this module.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SitePlatform } from '@fw/adapters';
import type { Reader } from '@fw/eventlog';
import { loadRemoteApprovals, readSites, type SiteConnection, siteOf } from '@fw/ledger';
import { findPolicy, loadPolicy } from '@fw/policy';
import { resolveGitHost } from '../pipeline/run-start.ts';
import { latestCatalogDay } from '../runtime/site-catalog.ts';
import { openConnectedSite } from '../runtime/site-open.ts';
import { createPlaygrounds, parsePlaygroundName } from './playground.ts';
import { listProposals, readProposal } from './propose.ts';
import { siteRepoMirror } from './propose-project.ts';
import {
  listReleases,
  publishProposal,
  type ReleaseContext,
  restoreRelease,
  type SiteApproval,
} from './release.ts';

export interface SiteHostDeps {
  home: string;
  repoRoot: string;
  reader: Reader;
  bin?: string;
  now?: () => Date;
  /** For tests: the platform for a connection instead of opening one. */
  platformFor?: (c: SiteConnection) => SitePlatform;
  /** For tests: the site repository's pull requests instead of the mirror's host. */
  gitHostFor?: (c: SiteConnection, siteId: string) => Promise<ReleaseContext['gitHost']>;
}

export interface SiteComment {
  by: string;
  at: string;
  text: string;
}

const PID = /^[A-Za-z0-9_-]{1,100}$/;
const TEXT_MAX = 2000;
const refused = (code: string, message: string) => Object.assign(new Error(message), { code });
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export function createSiteHost(d: SiteHostDeps) {
  const now = d.now ?? (() => new Date());
  const open = (ref: string) => {
    const p = siteOf(d.reader, ref);
    if (!p.connection) throw refused('NOT_FOUND', `${p.slug} has no site (fw site connect ${p.slug} ...)`);
    const platform = d.platformFor?.(p.connection);
    const opened = openConnectedSite(p.connection, {
      home: d.home,
      ...(d.bin ? { bin: d.bin } : {}),
      ...(platform ? { platform } : {}),
      now,
    });
    return { ...p, connection: p.connection, ...opened };
  };
  // Runs a step on an opened site; a platform error leaves with the secret scrubbed and its code kept.
  const onSite = async <T>(ref: string, fn: (s: ReturnType<typeof open>) => Promise<T>): Promise<T> => {
    const s = open(ref);
    try {
      return await fn(s);
    } catch (e) {
      const err = e as Error & { code?: string };
      throw Object.assign(new Error(s.scrub(err.message)), { code: err.code ?? 'SITE_FAILED' });
    }
  };
  const commentsOf = (siteId: string, pid: string): SiteComment[] => {
    const f = join(d.home, 'sites', siteId, 'comments', `${pid}.jsonl`);
    if (!PID.test(pid) || !existsSync(f)) return [];
    return readFileSync(f, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as SiteComment);
  };
  const releaseCtx = (s: ReturnType<typeof open>): ReleaseContext => ({
    home: d.home,
    site_id: s.project_id,
    site: s.site,
    policy: loadPolicy(findPolicy(d.repoRoot, d.home)),
    remote: loadRemoteApprovals(d.repoRoot, d.home),
    now,
  });
  // FW-C-208: publish checks that no live edit is still waiting, which needs the site repository's
  // pull requests. When they cannot be read the host is left out, and publish refuses: safe, not stuck.
  const gitHostOf = async (s: ReturnType<typeof open>): Promise<ReleaseContext['gitHost']> => {
    try {
      if (d.gitHostFor) return await d.gitHostFor(s.connection, s.project_id);
      if (!s.connection.repo_url) return undefined;
      const cwd = await siteRepoMirror(d.home, s.project_id, s.connection.repo_url);
      return resolveGitHost(process.env.FW_GIT_HOST, cwd, process.env);
    } catch {
      return undefined;
    }
  };
  const approvalOf = (body: Record<string, unknown>): SiteApproval => {
    const a = body.approval;
    if (!a || typeof a !== 'object')
      throw refused('BAD_ARGUMENT', 'an approval from flowweb.app is required');
    return a as SiteApproval;
  };

  return {
    /** GET /v1/sites: every connected site. A site that cannot be reached says why instead of failing all. */
    async list() {
      const out = [];
      for (const [projectId, c] of Object.entries(readSites(d.reader))) {
        const p = siteOf(d.reader, projectId);
        const releases = (() => {
          try {
            return listReleases(d.home, projectId);
          } catch {
            return [];
          }
        })();
        const published = new Set(
          releases.filter((r) => r.kind === 'publish').map((r) => `${r.copy_id}\0${r.content_hash}`),
        );
        const current = releases.find((r) => r.current) ?? null;
        const view = {
          id: projectId,
          slug: p.slug,
          name: p.slug,
          platform: c.platform,
          site: c.site,
          live: current
            ? {
                copy_id: current.copy_id,
                content_hash: current.content_hash,
                published_at: current.published_at,
              }
            : null,
          playgrounds: [] as {
            copy_id: string;
            person_key: string;
            preview_url: string | null;
            changed: null;
          }[],
          proposals: listProposals(d.home, projectId).map((x) => ({
            id: x.id,
            copy_id: x.preview.copy_id,
            content_hash: x.preview.content_hash,
            title: x.title,
            note: x.note,
            proposed_by: x.proposer.id,
            created_at: x.created_at,
            preview_url: x.preview.preview_url,
            pr_url: x.pr.url,
            checks: x.checks.every((k) => k.ok) ? 'passed' : 'failed',
            status: published.has(`${x.preview.copy_id}\0${x.preview.content_hash}`) ? 'published' : 'open',
            comments: commentsOf(projectId, x.id),
          })),
          releases: releases.map((r) => ({
            id: r.id,
            kind: r.kind,
            copy_id: r.copy_id,
            content_hash: r.content_hash,
            published_at: r.published_at,
            approved_by: r.approved_by,
            current: r.current,
          })),
          // FW-C-206: the store's newest product and price record. A damaged record says so, never "no changes".
          catalog_changes: (() => {
            try {
              return latestCatalogDay(d.home, projectId);
            } catch (e) {
              return { error: `the product and price record could not be read: ${(e as Error).message}` };
            }
          })(),
          error: null as string | null,
        };
        try {
          await onSite(projectId, async (s) => {
            for (const copy of await s.site.listCopies()) {
              const pg = copy.role === 'copy' ? parsePlaygroundName(copy.name) : null;
              if (pg)
                view.playgrounds.push({
                  copy_id: copy.id,
                  person_key: pg.person_key,
                  preview_url: copy.preview_url,
                  changed: null,
                });
            }
          });
        } catch (e) {
          view.error = (e as Error).message;
        }
        out.push(view);
      }
      return out;
    },

    /** POST .../site/playgrounds { owner }: the person's playground, made from live if they have none. */
    playground: (ref: string, body: Record<string, unknown>) =>
      onSite(ref, (s) => createPlaygrounds(s.site).open({ id: str(body.owner), label: str(body.label) })),

    /** POST .../site/playgrounds/{copy}/reset { by }: only the person's own playground. */
    reset: (ref: string, copyId: string, body: Record<string, unknown>) =>
      onSite(ref, async (s) => {
        const pgs = createPlaygrounds(s.site);
        const person = { id: str(body.by) };
        const mine = await pgs.find(person);
        if (!mine || mine.copy.id !== copyId)
          throw refused('FORBIDDEN', `playground ${copyId} is not the playground of the person asking`);
        return pgs.reset(person);
      }),

    /** POST .../site/proposals/{pid}/comments { text, by }: appended, never edited. */
    comment(ref: string, pid: string, body: Record<string, unknown>): SiteComment {
      const p = siteOf(d.reader, ref);
      if (!PID.test(pid) || !readProposal(d.home, p.project_id, pid))
        throw refused('NOT_FOUND', `${p.slug} has no proposal ${pid}`);
      const text = str(body.text);
      const by = str(body.by);
      if (!by || !text || text.length > TEXT_MAX)
        throw refused('BAD_ARGUMENT', `a comment needs who wrote it and 1 to ${TEXT_MAX} characters`);
      const c: SiteComment = { by, at: now().toISOString(), text };
      const dir = join(d.home, 'sites', p.project_id, 'comments');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      appendFileSync(join(dir, `${pid}.jsonl`), `${JSON.stringify(c)}\n`);
      return c;
    },

    /** POST .../site/proposals/{pid}/publish { approval }. */
    publish: (ref: string, pid: string, body: Record<string, unknown>) =>
      onSite(ref, async (s) => {
        const x = PID.test(pid) ? readProposal(d.home, s.project_id, pid) : null;
        if (!x) throw refused('NOT_FOUND', `${s.slug} has no proposal ${pid}`);
        const proposal = {
          copy_id: x.preview.copy_id,
          content_hash: x.preview.content_hash,
          proposed_by: x.proposer.id,
        };
        const gitHost = await gitHostOf(s);
        return publishProposal(
          { ...releaseCtx(s), ...(gitHost ? { gitHost } : {}) },
          proposal,
          approvalOf(body),
        );
      }),

    /** POST .../site/releases/{rid}/restore { approval }: undo to a kept release. */
    restore: (ref: string, rid: string, body: Record<string, unknown>) =>
      onSite(ref, (s) => restoreRelease(releaseCtx(s), rid, approvalOf(body))),
  };
}

export type SiteHost = ReturnType<typeof createSiteHost>;
