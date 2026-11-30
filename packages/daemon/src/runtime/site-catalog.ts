// FW-C-197: the daily record of product and price changes, run by fwd beside the daily site snapshot.
//
//   $FW_HOME/sites/<site_id>/catalog/<YYYY-MM-DD>.json   one record per (UTC) day, written once
//
// The folder sits under sites/, so `fw backup` carries it. Only a site whose connection names a
// catalog credential is read; that secret is a separate one that can only read. Each new record is
// one system.backup_completed event (kind site_catalog) that says what changed in plain words; a
// site that fails is one system.health_degraded event and the rest still run. Nothing here writes to
// the platform, and the secret is removed from any error text before it is recorded.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type CatalogReader,
  type CatalogRecord,
  describeCatalogChange,
  openCatalogReader,
  recordCatalogDay,
} from '@fw/adapters';
import type { Reader, Writer } from '@fw/eventlog';
import { readSites } from '@fw/ledger';
import { redactLiterals, resolveCredential } from '../creds/index.ts';
import { UnsafePathError } from './paths.ts';

export interface CatalogSite {
  site_id: string;
  /** Opens the platform's reader when the record first needs it; null when it offers none. */
  open(): CatalogReader | null;
  /** Removes this site's secret from text. */
  scrub?(text: string): string;
}

export interface DailyCatalogResult {
  site_id: string;
  day: string;
  status: 'recorded' | 'already_recorded' | 'not_offered' | 'failed';
  changes?: number;
  summary?: string[];
  error?: string;
}

const SITE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** How many change sentences one event carries; the record file always holds them all. */
export const CATALOG_EVENT_LINES = 20;

export function catalogDir(home: string, siteId: string): string {
  if (typeof siteId !== 'string' || !SITE_ID_RE.test(siteId))
    throw new UnsafePathError(`invalid site id: ${JSON.stringify(siteId)}`);
  return join(home, 'sites', siteId, 'catalog');
}

/** FW-C-204: the newest day's record for one site, as a page can show it. */
export interface LatestCatalogDay {
  day: string;
  taken_at: string;
  /** The earlier day it was compared with; null on the first day. */
  compared_with: string | null;
  changes: number;
  /** Every change as a plain sentence. */
  summary: string[];
  currency: string | null;
}

/**
 * Reads the newest record a site has, or null when it has none yet. It only reads the file fwd
 * already wrote. A record that cannot be read throws, so a damaged file is never shown as "no changes".
 */
export function latestCatalogDay(home: string, siteId: string): LatestCatalogDay | null {
  const dir = catalogDir(home, siteId);
  if (!existsSync(dir)) return null;
  const file = readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
    .at(-1);
  if (!file) return null;
  const r = JSON.parse(readFileSync(join(dir, file), 'utf8')) as CatalogRecord;
  return {
    day: r.date,
    taken_at: r.taken_at,
    compared_with: r.previous?.date ?? null,
    changes: r.changes.length,
    summary: r.changes.map((c) => describeCatalogChange(c, r.catalog.currency)),
    currency: r.catalog.currency,
  };
}

/** Today's product and price record for every site that does not have one yet. */
export async function runDailyCatalogRecords(
  home: string,
  writer: Writer,
  sites: readonly CatalogSite[],
  opts: { now?: Date } = {},
): Promise<DailyCatalogResult[]> {
  const now = opts.now ?? new Date();
  const day = now.toISOString().slice(0, 10);
  const out: DailyCatalogResult[] = [];
  for (const s of sites) {
    try {
      const dir = catalogDir(home, s.site_id);
      const r = await recordCatalogDay({ reader: s.open(), dir, now: () => now });
      if (r.status === 'not_offered') {
        out.push({ site_id: s.site_id, day, status: 'not_offered' });
        continue;
      }
      if (r.status === 'recorded')
        writer.appendEvent({
          type: 'system.backup_completed',
          actor_kind: 'system',
          actor_id: 'fw.site_catalog',
          payload: {
            kind: 'site_catalog',
            site_id: s.site_id,
            day: r.record.date,
            backup_ref: r.path,
            content_hash: r.record.catalog_hash,
            products: r.record.catalog.products.length,
            changes: r.record.changes.length,
            compared_with: r.record.previous?.date ?? null,
            summary: r.summary.slice(0, CATALOG_EVENT_LINES),
          },
        });
      out.push({
        site_id: s.site_id,
        day: r.record.date,
        status: r.status,
        changes: r.record.changes.length,
        summary: r.summary,
      });
    } catch (e) {
      const raw = (e as Error)?.message ?? String(e);
      const error = s.scrub ? s.scrub(raw) : raw;
      writer.appendEvent({
        type: 'system.health_degraded',
        actor_kind: 'system',
        actor_id: 'fw.site_catalog',
        payload: { component: 'site_catalog', site_id: String(s.site_id), day, detail: error },
      });
      out.push({ site_id: String(s.site_id), day, status: 'failed', error });
    }
  }
  return out;
}

/**
 * Every connected site whose connection names a catalog credential, keyed by its project id. The
 * handle is resolved only when the record first reads, so a missing secret fails that site alone.
 */
export function connectedCatalogSites(reader: Reader, home: string): CatalogSite[] {
  return Object.entries(readSites(reader))
    .filter(([, c]) => !!c.catalog_credential)
    .map(([site_id, c]) => {
      let secret = '';
      return {
        site_id,
        open() {
          secret = resolveCredential(c.catalog_credential as string, { home });
          return openCatalogReader(c.platform, { site: c.site, secret });
        },
        scrub: (text: string) => (secret ? redactLiterals(text, [secret]) : text),
      };
    });
}
