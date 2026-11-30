// FW-C-177: playgrounds. Each person gets one private copy of the live site to change as they like,
// through the site guard (FW-C-173), so the live site is never written and nothing is ever deleted.
//
// A playground is an ordinary copy on the platform whose name ends in a marker, `[pg-<key>.<n>]`:
// <key> is a short hash of the person's member id (the id itself never reaches the platform) and <n>
// is the generation. Nothing is stored on FlowWeb's side, so there is no record to drift from the
// site. A copy that has since been made live is never treated as a playground.
//
// Reset puts every file back to the live site's version. The port cannot remove a file, so when the
// playground holds files the live site does not have, reset starts the next generation from live and
// leaves the old copy where it is. Every creation, reset and refusal is reported through onEvent.
import { createHash } from 'node:crypto';
import type { GuardedSite, SiteCopy, SiteFiles, WriteOptions } from '@fw/adapters';

export interface PlaygroundPerson {
  /** The member id. Only a hash of it is written to the platform. */
  id: string;
  /** A short name shown in the copy's name on the platform, e.g. a first name. */
  label?: string;
}

export interface Playground {
  person_key: string;
  generation: number;
  copy: SiteCopy;
  /** A link that shows the playground without making it live; null when the platform has none. */
  preview_url: string | null;
}

/** How a playground differs from the live site, by file path. */
export interface PlaygroundChanges {
  /** In the playground, not on the live site. */
  added: string[];
  /** In both, with different content. */
  changed: string[];
  /** On the live site, not in the playground. */
  missing: string[];
  /** The paths above that the client owns; FlowWeb never authors these. */
  owned: string[];
  same: boolean;
}

export interface PlaygroundReset {
  playground: Playground;
  /** `in_place`: the same copy now matches live. `fresh_copy`: a new copy was started from live. */
  mode: 'in_place' | 'fresh_copy';
  /** Files put back to the live version (in_place). */
  restored: string[];
  /** The copy left behind by a fresh_copy reset. It is kept, not deleted. */
  kept: SiteCopy | null;
}

export type PlaygroundErrorCode =
  | 'PLAYGROUND_BAD_PERSON'
  | 'PLAYGROUND_NONE'
  | 'PLAYGROUND_LIMIT'
  | 'PLAYGROUND_RESET_INCOMPLETE';

export class PlaygroundError extends Error {
  readonly code: PlaygroundErrorCode;
  constructor(code: PlaygroundErrorCode, message: string) {
    super(message);
    this.name = 'PlaygroundError';
    this.code = code;
  }
}

export interface PlaygroundEvent {
  type: 'playground.created' | 'playground.reset' | 'playground.refused';
  platform: string;
  person_key: string | null;
  copy_id: string | null;
  code?: PlaygroundErrorCode;
  detail: string;
}

export interface PlaygroundOptions {
  onEvent?: (e: PlaygroundEvent) => void;
  /** The most copies the site may hold, live included. A new playground past it is refused. */
  maxCopies?: number;
}

export interface Playgrounds {
  /** The person's playground, made from the live site if they have none. Safe to call again. */
  open(person: PlaygroundPerson): Promise<Playground>;
  find(person: PlaygroundPerson): Promise<Playground | null>;
  /** Everyone's current playground. */
  list(): Promise<Playground[]>;
  /** Writes to the person's own playground and nowhere else. The guard's rules still apply. */
  write(person: PlaygroundPerson, files: SiteFiles, opts?: WriteOptions): Promise<Playground>;
  changes(person: PlaygroundPerson): Promise<PlaygroundChanges>;
  reset(person: PlaygroundPerson): Promise<PlaygroundReset>;
}

const MARKER = /\[pg-([0-9a-f]{10})\.(\d{1,6})\]$/;
const LABEL_MAX = 16;

/** The short, stable key that stands for a person in a copy's name. */
export function playgroundKey(personId: string): string {
  return createHash('sha256').update(personId).digest('hex').slice(0, 10);
}

/** The platform name of one generation of a person's playground. At most 50 characters. */
export function playgroundName(person: PlaygroundPerson, generation: number): string {
  const label = (person.label ?? '')
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .trim()
    .slice(0, LABEL_MAX)
    .trim();
  return `Playground${label ? `: ${label}` : ''} [pg-${playgroundKey(person.id)}.${generation}]`;
}

/** Reads the marker from a copy's name; null when the copy is not a playground. */
export function parsePlaygroundName(name: string): { person_key: string; generation: number } | null {
  const m = MARKER.exec(name);
  return m ? { person_key: m[1]!, generation: Number(m[2]) } : null;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

export function createPlaygrounds(site: GuardedSite, opts: PlaygroundOptions = {}): Playgrounds {
  const emit = (e: Omit<PlaygroundEvent, 'platform'>) => opts.onEvent?.({ platform: site.platform, ...e });
  const refuse = (
    code: PlaygroundErrorCode,
    personKey: string | null,
    copyId: string | null,
    detail: string,
  ): never => {
    emit({ type: 'playground.refused', person_key: personKey, copy_id: copyId, code, detail });
    throw new PlaygroundError(code, detail);
  };

  const keyOf = (person: PlaygroundPerson): string => {
    const id = person?.id;
    if (typeof id !== 'string' || !id.trim() || id.length > 200)
      return refuse('PLAYGROUND_BAD_PERSON', null, null, 'a playground needs the member it belongs to');
    return playgroundKey(id);
  };

  /** Every marked copy of one person (or of everyone), live ones included, newest generation first. */
  const marked = async (key?: string) => {
    const out: { person_key: string; generation: number; copy: SiteCopy }[] = [];
    for (const copy of await site.listCopies()) {
      const m = parsePlaygroundName(copy.name);
      if (m && (!key || m.person_key === key)) out.push({ ...m, copy });
    }
    return out.sort((a, b) => b.generation - a.generation || (a.copy.id < b.copy.id ? -1 : 1));
  };
  const toPlayground = (m: { person_key: string; generation: number; copy: SiteCopy }): Playground => ({
    ...m,
    preview_url: m.copy.preview_url,
  });
  const current = async (key: string) => {
    const mine = (await marked(key)).find((m) => m.copy.role === 'copy');
    return mine ? toPlayground(mine) : null;
  };

  const create = async (person: PlaygroundPerson, key: string, why: string): Promise<Playground> => {
    const all = await site.listCopies();
    if (opts.maxCopies !== undefined && all.length >= opts.maxCopies)
      refuse(
        'PLAYGROUND_LIMIT',
        key,
        null,
        `the site already holds ${all.length} copies, the most allowed (${opts.maxCopies}); remove an old copy on ${site.platform} first`,
      );
    const generation = ((await marked(key))[0]?.generation ?? 0) + 1;
    const copy = await site.createCopy(playgroundName(person, generation));
    emit({ type: 'playground.created', person_key: key, copy_id: copy.id, detail: `${copy.name}: ${why}` });
    return { person_key: key, generation, copy, preview_url: copy.preview_url };
  };

  // One person's open and reset run one at a time, so two quick calls cannot make two playgrounds.
  const queues = new Map<string, Promise<unknown>>();
  const inTurn = <T>(key: string, body: () => Promise<T>): Promise<T> => {
    const run = (queues.get(key) ?? Promise.resolve()).then(body, body);
    queues.set(
      key,
      run.catch(() => {}),
    );
    return run;
  };

  const need = async (key: string, doing: string) =>
    (await current(key)) ??
    refuse('PLAYGROUND_NONE', key, null, `cannot ${doing}: this person has no playground yet`);

  const diff = async (copyId: string) => {
    const live = await site.readFiles((await site.liveCopy()).id);
    const mine = await site.readFiles(copyId);
    const added = [...mine.keys()].filter((p) => !live.has(p)).sort();
    const missing = [...live.keys()].filter((p) => !mine.has(p)).sort();
    const changed = [...live.keys()]
      .filter((p) => mine.has(p) && !sameBytes(live.get(p)!, mine.get(p)!))
      .sort();
    return { live, added, changed, missing };
  };

  return {
    async open(person) {
      const key = keyOf(person);
      return inTurn(key, async () => (await current(key)) ?? create(person, key, 'a new playground'));
    },

    async find(person) {
      return current(keyOf(person));
    },

    async list() {
      const seen = new Set<string>();
      return (await marked())
        .filter((m) => m.copy.role === 'copy' && !seen.has(m.person_key) && seen.add(m.person_key))
        .map(toPlayground);
    },

    async write(person, files, wopts) {
      const pg = await need(keyOf(person), 'write');
      await site.writeFiles(pg.copy.id, files, wopts);
      return pg;
    },

    async changes(person) {
      const pg = await need(keyOf(person), 'compare');
      const { added, changed, missing } = await diff(pg.copy.id);
      const owned = [...added, ...changed, ...missing].filter((p) => site.isOwned(p)).sort();
      return { added, changed, missing, owned, same: !added.length && !changed.length && !missing.length };
    },

    async reset(person) {
      const key = keyOf(person);
      return inTurn(key, async () => {
        const pg = await need(key, 'reset');
        const { live, added, changed, missing } = await diff(pg.copy.id);
        if (added.length) {
          const fresh = await create(person, key, `reset; ${pg.copy.name} is kept`);
          emit({
            type: 'playground.reset',
            person_key: key,
            copy_id: fresh.copy.id,
            detail: `started again from the live site; ${pg.copy.name} held ${added.length} files the live site does not have and is kept`,
          });
          return { playground: fresh, mode: 'fresh_copy', restored: [], kept: pg.copy };
        }
        const restored = [...changed, ...missing];
        if (restored.length)
          await site.writeFiles(pg.copy.id, new Map(restored.map((p) => [p, live.get(p)!])), {
            carryOwned: true,
          });
        const after = await diff(pg.copy.id);
        if (after.added.length || after.changed.length || after.missing.length)
          refuse(
            'PLAYGROUND_RESET_INCOMPLETE',
            key,
            pg.copy.id,
            `${pg.copy.name} still differs from the live site after the reset; try again`,
          );
        emit({
          type: 'playground.reset',
          person_key: key,
          copy_id: pg.copy.id,
          detail: `${pg.copy.name} matches the live site again (${restored.length} files put back)`,
        });
        return { playground: pg, mode: 'in_place', restored, kept: null };
      });
    },
  };
}
