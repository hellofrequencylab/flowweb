// FW-C-178: a daily snapshot of a client's live site, kept in the home so `fw backup` carries it.
//
//   $FW_HOME/sites/<site_id>/blobs/<sha256>            each file body, stored once however often it recurs
//   $FW_HOME/sites/<site_id>/snapshots/<YYYY-MM-DD>.json   which files the live site held that (UTC) day
//
// Taking a snapshot only reads the live copy; nothing is written to the platform. One snapshot per
// site per day: a second run the same day returns the first. Nothing here deletes or overwrites a
// snapshot, and a stored file that no longer matches its hash is refused when read. File paths come
// from the platform and are only ever JSON keys, never paths on this disk.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type SiteCopy, type SiteFiles, siteContentHash } from '@fw/adapters';
import { type Reader, sha256Hex, type Writer } from '@fw/eventlog';
import { readSites } from '@fw/ledger';
import { UnsafePathError } from './paths.ts';
import { type ConnectedSite, openConnectedSite } from './site-open.ts';

/** What a snapshot needs of a site: a guarded site fits, and so does anything that can only read. */
export interface SnapshotSource {
  readonly platform: string;
  liveCopy(): Promise<SiteCopy>;
  readFiles(copyId: string): Promise<SiteFiles>;
}

export interface SiteSnapshot {
  format: 1;
  site_id: string;
  platform: string;
  /** UTC day the snapshot stands for, YYYY-MM-DD. */
  day: string;
  taken_at: string;
  copy_id: string;
  copy_name: string;
  /** siteContentHash of the live files, the same hash approvals bind to. */
  content_hash: string;
  bytes: number;
  files: Record<string, { sha256: string; bytes: number }>;
}

export interface DailySnapshotResult {
  site_id: string;
  day: string;
  taken: boolean;
  content_hash?: string;
  error?: string;
}

const SITE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function siteDir(home: string, siteId: string): string {
  if (typeof siteId !== 'string' || !SITE_ID_RE.test(siteId))
    throw new UnsafePathError(`invalid site id: ${JSON.stringify(siteId)}`);
  return join(home, 'sites', siteId);
}

/** Writes a file that never appears half-written: a private temporary name, then a rename. */
function writeWhole(path: string, body: Uint8Array | string): void {
  const part = `${path}.${process.pid}.part`;
  writeFileSync(part, body, { mode: 0o600 });
  renameSync(part, path);
}

/** Days that have a snapshot, oldest first. */
export function listSiteSnapshots(home: string, siteId: string): string[] {
  const dir = join(siteDir(home, siteId), 'snapshots');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith('.json') && DAY_RE.test(n.slice(0, -5)))
    .map((n) => n.slice(0, -5))
    .sort();
}

/** Reads the live copy and stores it as today's snapshot, unless today already has one. */
export async function takeSiteSnapshot(
  home: string,
  siteId: string,
  site: SnapshotSource,
  opts: { now?: Date } = {},
): Promise<{ snapshot: SiteSnapshot; taken: boolean }> {
  const dir = siteDir(home, siteId);
  const now = opts.now ?? new Date();
  const day = now.toISOString().slice(0, 10);
  const file = join(dir, 'snapshots', `${day}.json`);
  if (existsSync(file))
    return { snapshot: JSON.parse(readFileSync(file, 'utf8')) as SiteSnapshot, taken: false };

  const live = await site.liveCopy();
  const liveFiles = await site.readFiles(live.id);
  mkdirSync(join(dir, 'blobs'), { recursive: true, mode: 0o700 });
  mkdirSync(join(dir, 'snapshots'), { recursive: true, mode: 0o700 });
  const files: SiteSnapshot['files'] = {};
  let bytes = 0;
  for (const path of [...liveFiles.keys()].sort()) {
    const body = liveFiles.get(path) as Uint8Array;
    const sha256 = sha256Hex(body);
    const blob = join(dir, 'blobs', sha256);
    if (!existsSync(blob)) writeWhole(blob, body);
    files[path] = { sha256, bytes: body.byteLength };
    bytes += body.byteLength;
  }
  const snapshot: SiteSnapshot = {
    format: 1,
    site_id: siteId,
    platform: site.platform,
    day,
    taken_at: now.toISOString(),
    copy_id: live.id,
    copy_name: live.name,
    content_hash: siteContentHash(liveFiles),
    bytes,
    files,
  };
  writeWhole(file, `${JSON.stringify(snapshot, null, 2)}\n`);
  return { snapshot, taken: true };
}

/** One day's snapshot and its files, each checked against its recorded hash before it is returned. */
export function readSiteSnapshot(
  home: string,
  siteId: string,
  day: string,
): { snapshot: SiteSnapshot; files: SiteFiles } {
  const dir = siteDir(home, siteId);
  if (!DAY_RE.test(day)) throw new UnsafePathError(`invalid snapshot day: ${JSON.stringify(day)}`);
  const file = join(dir, 'snapshots', `${day}.json`);
  if (!existsSync(file)) throw new Error(`no snapshot of ${siteId} for ${day}`);
  const snapshot = JSON.parse(readFileSync(file, 'utf8')) as SiteSnapshot;
  const files: SiteFiles = new Map();
  for (const [path, f] of Object.entries(snapshot.files)) {
    const blob = join(dir, 'blobs', f.sha256);
    const body = /^[0-9a-f]{64}$/.test(f.sha256) && existsSync(blob) ? readFileSync(blob) : undefined;
    if (!body || sha256Hex(body) !== f.sha256)
      throw new Error(`snapshot ${siteId} ${day}: stored file ${path} does not match its recorded hash`);
    files.set(path, new Uint8Array(body));
  }
  if (siteContentHash(files) !== snapshot.content_hash)
    throw new Error(`snapshot ${siteId} ${day}: the file list does not match its recorded hash`);
  return { snapshot, files };
}

/**
 * Today's snapshot for every site that does not have one yet. Each new snapshot is one
 * system.backup_completed event (kind site_snapshot); a site that fails is one
 * system.health_degraded event and the rest still run. Proven by probes/runtime/site-snapshot.
 */
export async function runDailySiteSnapshots(
  home: string,
  writer: Writer,
  sites: readonly { site_id: string; site: SnapshotSource }[],
  opts: { now?: Date } = {},
): Promise<DailySnapshotResult[]> {
  const day = (opts.now ?? new Date()).toISOString().slice(0, 10);
  const out: DailySnapshotResult[] = [];
  for (const { site_id, site } of sites) {
    try {
      const { snapshot: s, taken } = await takeSiteSnapshot(home, site_id, site, opts);
      if (taken)
        writer.appendEvent({
          type: 'system.backup_completed',
          actor_kind: 'system',
          actor_id: 'fw.site_snapshot',
          payload: {
            kind: 'site_snapshot',
            site_id,
            day: s.day,
            backup_ref: join(home, 'sites', site_id, 'snapshots', `${s.day}.json`),
            content_hash: s.content_hash,
            bytes: s.bytes,
            files: Object.keys(s.files).length,
          },
        });
      out.push({ site_id, day: s.day, taken, content_hash: s.content_hash });
    } catch (e) {
      const error = (e as Error)?.message ?? String(e);
      writer.appendEvent({
        type: 'system.health_degraded',
        actor_kind: 'system',
        actor_id: 'fw.site_snapshot',
        payload: { component: 'site_snapshot', site_id: String(site_id), day, detail: error },
      });
      out.push({ site_id, day, taken: false, error });
    }
  }
  return out;
}

/**
 * Every site connected with `fw site connect`, keyed by its project id. A site is opened (the one
 * guarded way, FW-C-185) only when the snapshot first reads it, so a missing credential fails that
 * site alone, and any error text has the secret removed before it is recorded.
 */
export function connectedSnapshotSites(
  reader: Reader,
  home: string,
  bin?: string,
): { site_id: string; site: SnapshotSource }[] {
  return Object.entries(readSites(reader)).map(([site_id, c]) => {
    let opened: ConnectedSite | undefined;
    const via = async <T>(fn: (s: ConnectedSite['site']) => Promise<T>): Promise<T> => {
      try {
        if (!opened) opened = openConnectedSite(c, { home, ...(bin ? { bin } : {}) });
        return await fn(opened.site);
      } catch (e) {
        const msg = (e as Error)?.message ?? String(e);
        throw new Error(opened ? opened.scrub(msg) : msg);
      }
    };
    const site: SnapshotSource = {
      platform: c.platform,
      liveCopy: () => via((s) => s.liveCopy()),
      readFiles: (id) => via((s) => s.readFiles(id)),
    };
    return { site_id, site };
  });
}
