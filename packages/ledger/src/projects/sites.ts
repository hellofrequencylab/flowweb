// FW-C-176: a project's site connection. Which live website the project looks after (a platform
// name, the site's address), the credential handle that unlocks it (never the secret), the
// repository its files are kept in, and the files the client owns (copied from live, never
// authored). Stored as one JSON document in settings under SITE_CONNECTIONS_KEY, keyed by project
// id, so connecting a site needs no schema change. Every change writes one project.updated event.
// The ledger stays vendor-blind: a platform is an opaque name the adapters package resolves.
import type { Reader, Writer } from '@fw/eventlog';
import { type Actor, ownerActor } from '../bootstrap.ts';
import { LedgerError } from '../errors.ts';
import { findProject } from './labels.ts';

export const SITE_CONNECTIONS_KEY = 'site_connections';

export interface SiteConnection {
  platform: string;
  /** The site's address on its platform, e.g. a store domain. */
  site: string;
  /** A credential handle (crd_...). The secret stays in the keychain or creds folder. */
  credential: string;
  repo_url: string | null;
  /** Globs for files the client owns: copied from live, never written by FlowWeb. */
  owned_paths: string[];
  /** FW-C-197: a second handle, for a secret that can only read products and prices. Absent: none. */
  catalog_credential?: string;
  connected_at: string;
}

export interface SiteConnectInput {
  platform: string;
  site: string;
  credential: string;
  repo_url?: string | null;
  owned_paths?: string[];
  catalog_credential?: string | null;
}

export interface SiteConnectReport {
  project_id: string;
  slug: string;
  connection: SiteConnection;
  changed: boolean;
  event_seq: number | null;
}

const PLATFORM_RE = /^[a-z][a-z0-9-]{1,31}$/;
const SITE_RE = /^[a-z0-9][a-z0-9.-]{1,253}$/;
const HANDLE_RE = /^crd_[0-9A-Za-z]{4,40}$/;
const GLOB_RE = /^[A-Za-z0-9_.*?/{},-]{1,200}$/;
type SiteMap = Record<string, SiteConnection>;

const bad = (m: string) => new LedgerError('BAD_ARGUMENT', m);

export function readSites(r: Reader): SiteMap {
  const row = r.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [SITE_CONNECTIONS_KEY]);
  if (!row) return {};
  try {
    const v = JSON.parse(row.value) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as SiteMap) : {};
  } catch {
    return {};
  }
}

/** The project's site connection, or null when it has none. */
export function siteOf(
  r: Reader,
  ref: string,
): { project_id: string; slug: string; connection: SiteConnection | null } {
  const p = findProject(r, ref);
  return { project_id: p.id, slug: p.slug, connection: readSites(r)[p.id] ?? null };
}

function normalize(input: SiteConnectInput): Omit<SiteConnection, 'connected_at'> {
  const platform = String(input.platform ?? '')
    .trim()
    .toLowerCase();
  if (!PLATFORM_RE.test(platform))
    throw bad('platform must be a short lowercase name, e.g. the adapter name');
  const site = String(input.site ?? '')
    .trim()
    .toLowerCase();
  if (!SITE_RE.test(site)) throw bad('site must be the site address on its platform, e.g. a store domain');
  const credential = String(input.credential ?? '').trim();
  if (!HANDLE_RE.test(credential))
    throw bad(
      'credential must be a credential handle (crd_ followed by 4 to 40 letters or digits), never the secret',
    );
  const repo = input.repo_url == null ? '' : String(input.repo_url).trim();
  if (repo && !/^(https:\/\/|git@)[^\s]+$/.test(repo))
    throw bad('repo must be an https:// or git@ repository URL');
  // A user name or token inside an https address would put a secret in settings and in every clone.
  if (/^https:\/\/[^/]*@/.test(repo))
    throw bad('repo must not carry a user name or token; use the credential handle for access');
  const owned = [...new Set((input.owned_paths ?? []).map((g) => g.trim()).filter(Boolean))].sort();
  for (const g of owned)
    if (!GLOB_RE.test(g) || g.startsWith('/') || g.split('/').includes('..'))
      throw bad(`owned path ${JSON.stringify(g)} must be a relative path or glob inside the site`);
  const catalog = input.catalog_credential == null ? '' : String(input.catalog_credential).trim();
  if (catalog && !HANDLE_RE.test(catalog))
    throw bad('catalog credential must be a credential handle (crd_...), never the secret');
  if (catalog && catalog === credential)
    throw bad('catalog credential must be its own handle: a secret that can only read products');
  return {
    platform,
    site,
    credential,
    repo_url: repo || null,
    owned_paths: owned,
    ...(catalog ? { catalog_credential: catalog } : {}),
  };
}

/**
 * Connects a project to a site, or changes its connection. A connection that changes nothing writes
 * nothing. Writes the settings document and one project.updated event in one transaction.
 */
export function connectSite(
  w: Writer,
  ref: string,
  input: SiteConnectInput,
  actor?: Actor,
): SiteConnectReport {
  return w.transaction(() => {
    const by = actor ?? ownerActor(w);
    const project = findProject(w, ref);
    const next = normalize(input);
    const map = readSites(w);
    const prev = map[project.id];
    if (
      prev &&
      JSON.stringify({ ...prev, connected_at: '' }) === JSON.stringify({ ...next, connected_at: '' })
    )
      return {
        project_id: project.id,
        slug: project.slug,
        connection: prev,
        changed: false,
        event_seq: null,
      };
    const connection: SiteConnection = { ...next, connected_at: new Date().toISOString() };
    map[project.id] = connection;
    w.run(
      `INSERT INTO settings(key, value, trust_tier, description, updated_by) VALUES (?, ?, 1, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1,
         updated_by = excluded.updated_by,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      [
        SITE_CONNECTIONS_KEY,
        JSON.stringify(map),
        'The live site each project looks after, keyed by project id',
        ownerActor(w).id,
      ],
    );
    const version = w.get<{ version: number }>('SELECT version FROM settings WHERE key = ?', [
      SITE_CONNECTIONS_KEY,
    ])!.version;
    const ev = w.appendEvent({
      type: 'project.updated',
      actor_kind: by.kind,
      actor_id: by.id,
      project_id: project.id,
      idempotency_key: `${project.id}:site:${version}`,
      payload: { project_id: project.id, changed_fields: ['site'], changed_by: by.id, site: connection },
    });
    return { project_id: project.id, slug: project.slug, connection, changed: true, event_seq: ev.seq };
  });
}
