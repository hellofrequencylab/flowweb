// FW-C-173: the safety rules every site action passes through, whatever the platform.
//
//   1. The live copy is never written. Changes land on a copy and reach the live site only by publish.
//   2. Files the client owns (ownedPaths, e.g. a store's merchandising settings) are never authored by
//      FlowWeb. A write naming one is refused; with carryOwned the live site's own version is copied
//      across instead of the caller's, so a preview shows the client's current choices.
//   3. Publishing needs a grant for that copy, unexpired, unused, and minted for the exact content the
//      copy holds now. Any write after the approval makes the grant stale.
//   4. Nothing is deleted. The port has no delete, and publishing keeps the old live copy.
//
// Every refusal and every publish is reported through onEvent before the call returns or throws.
import { createHash } from 'node:crypto';
import {
  type PublishGrant,
  type SiteCopy,
  SiteError,
  type SiteErrorCode,
  type SiteEvent,
  type SiteFiles,
  type SitePlatform,
} from './types.ts';

export interface GuardOptions {
  /** Globs (`*` within a folder, `**` across folders) for files the client owns. */
  ownedPaths?: readonly string[];
  onEvent?: (e: SiteEvent) => void;
  /** Records a grant as spent; returns false when it was spent before. Default: remembered in memory. */
  spendGrant?: (grantId: string) => boolean;
  now?: () => Date;
}

export interface WriteOptions {
  /** Replace owned files in the write with the live site's version instead of refusing. */
  carryOwned?: boolean;
}

export interface GuardedSite {
  readonly platform: string;
  listCopies(): Promise<SiteCopy[]>;
  liveCopy(): Promise<SiteCopy>;
  readFiles(copyId: string): Promise<SiteFiles>;
  writeFiles(copyId: string, files: SiteFiles, opts?: WriteOptions): Promise<void>;
  /** A new copy of `fromCopyId`, or of the live copy when omitted. */
  createCopy(name: string, fromCopyId?: string): Promise<SiteCopy>;
  contentHash(copyId: string): Promise<string>;
  publish(copyId: string, grant: PublishGrant): Promise<void>;
  isOwned(path: string): boolean;
}

/** sha256 over every path and its bytes, in path order. Two copies with the same files hash the same. */
export function siteContentHash(files: SiteFiles): string {
  const h = createHash('sha256');
  for (const path of [...files.keys()].sort()) {
    const body = createHash('sha256').update(files.get(path)!).digest('hex');
    h.update(`${path}\0${body}\n`);
  }
  return h.digest('hex');
}

/** Converts a path glob to a regular expression: `**` crosses folders, `*` and `?` stay inside one. */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/';
      re += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

const BAD_PATH = /(^|\/)\.\.(\/|$)|^\/|\\|\0/;

export function guardSite(platform: SitePlatform, opts: GuardOptions = {}): GuardedSite {
  const owned = (opts.ownedPaths ?? []).map(globToRegExp);
  const spent = new Set<string>();
  const spend =
    opts.spendGrant ??
    ((id: string) => {
      if (spent.has(id)) return false;
      spent.add(id);
      return true;
    });
  const now = opts.now ?? (() => new Date());
  const isOwned = (path: string) => owned.some((r) => r.test(path));
  // Copies being published right now. A write to one waits for nothing: it is refused (see publish).
  const publishing = new Set<string>();

  const refuse = (code: SiteErrorCode, copyId: string | null, detail: string): never => {
    opts.onEvent?.({ type: 'site.refused', platform: platform.name, copy_id: copyId, code, detail });
    throw new SiteError(code, detail);
  };

  const copies = async () => platform.listCopies();
  const findCopy = async (id: string) => {
    const c = (await copies()).find((x) => x.id === id);
    return c ?? refuse('SITE_NO_COPY', id, `${platform.name} has no copy ${id}`);
  };
  const liveCopy = async () => {
    const live = (await copies()).filter((c) => c.role === 'live');
    if (live.length !== 1)
      return refuse('SITE_NO_LIVE', null, `${platform.name} shows ${live.length} live copies; expected one`);
    return live[0]!;
  };
  const contentHash = async (copyId: string) => siteContentHash(await platform.readFiles(copyId));

  return {
    platform: platform.name,
    listCopies: copies,
    liveCopy,
    isOwned,
    contentHash,
    readFiles: (copyId) => platform.readFiles(copyId),

    async writeFiles(copyId, files, wopts = {}) {
      const copy = await findCopy(copyId);
      if (copy.role === 'live')
        refuse(
          'SITE_LIVE_WRITE',
          copyId,
          `refused to write to the live site (${copy.name}); write to a copy`,
        );
      if (publishing.has(copyId))
        refuse('SITE_BUSY', copyId, `${copy.name} is being published; write again once it is live`);
      for (const path of files.keys())
        if (!path || BAD_PATH.test(path))
          refuse('SITE_BAD_PATH', copyId, `refused an unsafe file path: ${path}`);
      const ownedHere = [...files.keys()].filter(isOwned);
      if (ownedHere.length && !wopts.carryOwned)
        refuse(
          'SITE_OWNED_PATH',
          copyId,
          `refused to change files the client owns: ${ownedHere.join(', ')}. Their version is carried from the live site instead`,
        );
      const out: SiteFiles = new Map([...files].filter(([p]) => !isOwned(p)));
      if (ownedHere.length) {
        const liveFiles = await platform.readFiles((await liveCopy()).id);
        for (const p of ownedHere) {
          const theirs = liveFiles.get(p);
          if (theirs) out.set(p, theirs);
        }
      }
      if (out.size) await platform.writeFiles(copyId, out);
    },

    async createCopy(name, fromCopyId) {
      const from = fromCopyId ? (await findCopy(fromCopyId)).id : (await liveCopy()).id;
      return platform.createCopy(name, from);
    },

    async publish(copyId, grant) {
      const copy = await findCopy(copyId);
      if (copy.role === 'live') refuse('SITE_ALREADY_LIVE', copyId, `${copy.name} is already live`);
      if (grant.copy_id !== copyId)
        refuse('SITE_GRANT_MISMATCH', copyId, `the approval was for copy ${grant.copy_id}, not ${copyId}`);
      if (!(Date.parse(grant.expires_at) > now().getTime()))
        refuse('SITE_GRANT_EXPIRED', copyId, `the approval expired at ${grant.expires_at}; ask again`);
      // 🔴 WHAT GOES LIVE IS WHAT WAS APPROVED (Aikido 1579651692). The content was hashed, then the
      // platform was told to publish the copy as it is at that later moment, so a write in between went
      // live under an approval for other content. Writes through this guard are refused while the copy
      // is being published, and once it is live it is hashed again: content that differs from the grant
      // is taken down by putting the previous live copy back, and the publish is refused.
      if (publishing.has(copyId)) refuse('SITE_BUSY', copyId, `${copy.name} is already being published`);
      publishing.add(copyId);
      try {
        if ((await contentHash(copyId)) !== grant.content_hash)
          refuse('SITE_GRANT_STALE', copyId, `${copy.name} changed after it was approved; approve it again`);
        if (!spend(grant.grant_id))
          refuse('SITE_GRANT_USED', copyId, `approval ${grant.grant_id} was already used once`);
        const previous = await liveCopy();
        await platform.publish(copyId);
        if ((await contentHash(copyId)) !== grant.content_hash) {
          await platform.publish(previous.id);
          refuse(
            'SITE_GRANT_STALE',
            copyId,
            `${copy.name} changed while it was being published; ${previous.name} was put back live. Approve it again`,
          );
        }
      } finally {
        publishing.delete(copyId);
      }
      opts.onEvent?.({
        type: 'site.published',
        platform: platform.name,
        copy_id: copyId,
        detail: `${copy.name} is now live (approval ${grant.grant_id})`,
      });
    },
  };
}
