// FW-C-173: the site platform port. A "site" is a live website on a hosted platform whose look is a
// set of files (a store theme, a page builder's template set). The platform keeps several copies of
// those files; exactly one is live. Everything FlowWeb does to a client's site goes through this port,
// wrapped by guardSite (guard.ts), which holds the safety rules so no vendor adapter has to.
//
// The port deliberately has no delete: nothing FlowWeb does removes a copy or a file. Writes upsert.

/** One copy of the site's files on the platform. Exactly one copy has role 'live'. */
export interface SiteCopy {
  id: string;
  name: string;
  role: 'live' | 'copy';
  /** A link that shows this copy to a person without making it live; null when the platform has none. */
  preview_url: string | null;
}

/** File path (relative, forward slashes) to its bytes. */
export type SiteFiles = Map<string, Uint8Array>;

/** What a vendor adapter implements. Raw: no safety rules here; guardSite adds them. */
export interface SitePlatform {
  /** Plain name of the platform, for messages and events. */
  readonly name: string;
  listCopies(): Promise<SiteCopy[]>;
  readFiles(copyId: string): Promise<SiteFiles>;
  /** Creates or replaces the given files on one copy. Files not named are left as they are. */
  writeFiles(copyId: string, files: SiteFiles): Promise<void>;
  /** A new copy holding the same files as `fromCopyId`. */
  createCopy(name: string, fromCopyId: string): Promise<SiteCopy>;
  /** Makes the copy live. The copy that was live stays on the platform as an ordinary copy. */
  publish(copyId: string): Promise<void>;
}

/**
 * Permission to make one copy live, as it stood when someone approved it. The daemon mints it from a
 * hash-bound approval; guardSite checks it against the copy's content at the moment of publishing.
 */
export interface PublishGrant {
  grant_id: string;
  copy_id: string;
  /** siteContentHash of the copy when it was approved. */
  content_hash: string;
  /** ISO time after which the grant is refused. */
  expires_at: string;
}

export type SiteErrorCode =
  | 'SITE_LIVE_WRITE'
  | 'SITE_OWNED_PATH'
  | 'SITE_BAD_PATH'
  | 'SITE_NO_COPY'
  | 'SITE_NO_LIVE'
  | 'SITE_ALREADY_LIVE'
  | 'SITE_GRANT_MISMATCH'
  | 'SITE_GRANT_STALE'
  | 'SITE_GRANT_EXPIRED'
  | 'SITE_GRANT_USED'
  | 'SITE_BUSY'
  | 'SITE_PLATFORM';

/** A refusal or failure. Messages say what was refused and why, in plain words. */
export class SiteError extends Error {
  readonly code: SiteErrorCode;
  constructor(code: SiteErrorCode, message: string) {
    super(message);
    this.name = 'SiteError';
    this.code = code;
  }
}

/** Emitted by guardSite for every refusal and every publish, so no fail-safe fires silently. */
export interface SiteEvent {
  type: 'site.refused' | 'site.published';
  platform: string;
  copy_id: string | null;
  code?: SiteErrorCode;
  detail: string;
}
