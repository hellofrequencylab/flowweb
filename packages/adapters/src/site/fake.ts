// FW-C-173: an in-memory site platform for tests and rehearsals. Behaves as the port promises: one
// live copy, copies that start as an exact duplicate, upserting writes, and a publish that keeps the
// old live copy. Nothing here talks to a network.
import type { SiteCopy, SiteFiles, SitePlatform } from './types.ts';

export interface FakeSiteOptions {
  /** Files of the live copy at the start. */
  files?: Record<string, string | Uint8Array>;
  liveName?: string;
  /** Platform name shown in messages. Default "fake site". */
  name?: string;
}

export interface FakeSite extends SitePlatform {
  /** Every call the platform received, in order, for tests to assert on. */
  readonly calls: { op: string; copy_id: string }[];
}

const bytes = (v: string | Uint8Array) => (typeof v === 'string' ? new TextEncoder().encode(v) : v);

export function createFakeSite(opts: FakeSiteOptions = {}): FakeSite {
  let next = 1;
  const copies = new Map<string, { copy: SiteCopy; files: SiteFiles }>();
  const add = (name: string, role: SiteCopy['role'], files: SiteFiles) => {
    const id = `copy-${next++}`;
    copies.set(id, { copy: { id, name, role, preview_url: `https://fake.site/preview/${id}` }, files });
    return copies.get(id)!.copy;
  };
  add(
    opts.liveName ?? 'Live',
    'live',
    new Map(Object.entries(opts.files ?? {}).map(([p, v]) => [p, bytes(v)])),
  );
  const get = (id: string) => {
    const c = copies.get(id);
    if (!c) throw new Error(`fake site: no copy ${id}`);
    return c;
  };
  const calls: { op: string; copy_id: string }[] = [];

  return {
    name: opts.name ?? 'fake site',
    calls,
    async listCopies() {
      return [...copies.values()].map((c) => ({ ...c.copy }));
    },
    async readFiles(copyId) {
      calls.push({ op: 'read', copy_id: copyId });
      return new Map(get(copyId).files);
    },
    async writeFiles(copyId, files) {
      calls.push({ op: 'write', copy_id: copyId });
      const c = get(copyId);
      for (const [p, v] of files) c.files.set(p, v);
    },
    async createCopy(name, fromCopyId) {
      calls.push({ op: 'copy', copy_id: fromCopyId });
      return { ...add(name, 'copy', new Map(get(fromCopyId).files)) };
    },
    async publish(copyId) {
      calls.push({ op: 'publish', copy_id: copyId });
      const target = get(copyId);
      for (const c of copies.values()) c.copy.role = 'copy';
      target.copy.role = 'live';
    },
  };
}
