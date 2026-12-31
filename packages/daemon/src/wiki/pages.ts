// Wiki pages (FW-C-293): progress, pause and the Owner's yes or no for a program on this machine that writes
// the pages of an offline wiki with a local AI. The program is not FlowWeb and holds no FlowWeb token. The two
// only meet in a folder, and each side writes its own part of it:
//
//   $FW_HOME/wiki-pages/config.json   { "folder": "/absolute/path" }   absent: off, nothing read or written
//   <folder>/out/status/status.json   written by the program: counts and one word from WHY
//   <folder>/out/drafts/<id>.json     written by the program: one page waiting to be read
//   <folder>/control/pause/state.json written here: { "v": 1, "paused": true | false }
//   <folder>/control/decisions/<id>.json   written here: the yes or no, bound to the sha256 of the page's text
//   <folder>/control/approved/<id>.json    written here on a yes: the page as it was read. The program that wrote
//                                          the page cannot write here, so it cannot approve its own work
//
// Everything in out/ is hostile input: its words began on the open internet. Files are opened without following
// links, sizes are capped, shapes are checked, and the text is only ever shown as plain text. A page whose
// checksum does not match its text, or that hides control or direction characters, is not shown at all.
// The kill switch and the flows' own pause also pause the program. If they cannot be read, that is a pause too.
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { isAbsolute } from 'node:path';
import { nowIso, sha256Hex, type Writer } from '@fw/eventlog';
import { ownerId } from '@fw/ledger';
import { writeJsonAtomic } from '../flows/neighborhood-admin.ts';
import { inside } from '../fs-inside.ts';
import { clean } from '../machine/watch.ts';

export const FLOW_KEY = 'wiki-pages';
const MAX_FILE = 1_048_576;
const MAX_BODY = 200_000;
const MAX_PAGES = 1_000;
const ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const HEX64 = /^[0-9a-f]{64}$/;
/** Characters that could make a page read differently from what it says: control, invisible and direction ones. */
const HIDDEN: [number, number][] = [
  [0x00, 0x09],
  [0x0b, 0x1f],
  [0x7f, 0x9f],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x2069],
  [0xfeff, 0xfeff],
];
const hides = (text: string): boolean =>
  Array.from(text).some((ch) => {
    const c = ch.codePointAt(0) ?? 0;
    return HIDDEN.some(([from, to]) => c >= from && c <= to);
  });
/** The only reasons the program may give for not working, and the only problems a page may have. */
const WHY =
  'paused quiet_hours daily_limit too_warm someone_else low_memory ai_away disk_full nothing_due no_index'.split(
    ' ',
  );
const PROBLEMS = 'nothing_held challenger_not_trusted key_fact_clash no_key_facts key_fact_unsure'.split(' ');
/** Where the evidence is weaker than it looks. Shown beside the page before the Owner answers. */
const NOTES =
  'facts_changed no_official_source few_official_sources official_unread fact_wikipedia_only'.split(' ');
const COUNTS = ['pages', 'written', 'approved', 'waiting', 'held'] as const;

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const count = (x: unknown): number =>
  Number.isSafeInteger(x) && (x as number) >= 0 && (x as number) <= 1_000_000 ? (x as number) : 0;
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const time = (x: unknown): string | null => {
  const t = typeof x === 'string' && x.length < 40 ? Date.parse(x) : Number.NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

export interface WikiStatus {
  at: string;
  state: 'working' | 'waiting' | 'paused';
  why: string;
  now: string;
  minutes_today: number;
  counts: Record<(typeof COUNTS)[number], number>;
}
export interface WikiPageRow {
  id: string;
  title: string;
  section: string;
  safety: boolean;
  state: 'held' | 'ready';
  problems: string[];
  notes: string[];
  score: number;
  round: number;
  made: string | null;
  checksum: string;
  /** The Owner's answer to exactly this text, if there is one. */
  answer: 'yes' | 'no' | null;
}
export interface WikiPage extends WikiPageRow {
  body: string;
  sources: { n: number; url: string; title: string; official: boolean }[];
  checks: {
    sentences: number;
    one_source: number;
    clashes: number;
    traps_sent: number;
    traps_caught: number;
  };
}

function readJson(path: string): unknown {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > MAX_FILE) return null;
    return JSON.parse(readFileSync(fd, 'utf8'));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const isRealDir = (p: string): boolean => {
  try {
    return lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Written whole (a temporary name, then a rename), readable by the folder's group and nobody else. */
function writeControl(dir: string, name: string, value: unknown): boolean {
  if (!isRealDir(dir)) return false;
  const tmp = inside(dir, `.${name}.tmp-${process.pid}`);
  const fd = openSync(
    tmp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
    0o640,
  );
  try {
    writeSync(fd, `${JSON.stringify(value)}\n`);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, inside(dir, name));
  return true;
}

/** The folder in `<fwHome>/wiki-pages/config.json`, or null (off) when it is missing or not a whole path. */
export function wikiFolder(fwHome: string): string | null {
  const path = inside(fwHome, FLOW_KEY, 'config.json');
  const folder = existsSync(path) ? obj(readJson(path)).folder : undefined;
  return typeof folder === 'string' && isAbsolute(folder) && folder.length <= 300 ? folder : null;
}

const ownerPaused = (fwHome: string): boolean =>
  obj(readJson(inside(fwHome, FLOW_KEY, 'state.json'))).paused === true;

/** Keeps control/pause/state.json true to the Owner's pause and to FlowWeb's own stops. Returns what it holds. */
export function syncPause(o: { fwHome: string; stopped: () => boolean }): boolean | null {
  const folder = wikiFolder(o.fwHome);
  if (!folder) return null;
  let paused = true;
  try {
    paused = o.stopped() || ownerPaused(o.fwHome);
  } catch {
    /* the stops could not be read: paused */
  }
  const dir = inside(folder, 'control', 'pause');
  if (obj(readJson(inside(dir, 'state.json'))).paused !== paused)
    writeControl(dir, 'state.json', { v: 1, paused });
  return paused;
}

export function statusOf(raw: unknown): WikiStatus | null {
  const s = obj(raw);
  const at = time(s.at);
  if (s.v !== 1 || !at || !['working', 'waiting', 'paused'].includes(String(s.state))) return null;
  const c = obj(s.counts);
  return {
    at,
    state: s.state as WikiStatus['state'],
    why: WHY.includes(String(s.why)) ? String(s.why) : '',
    now: clean(s.now, 120),
    minutes_today: count(s.minutes_today),
    counts: Object.fromEntries(COUNTS.map((k) => [k, count(c[k])])) as WikiStatus['counts'],
  };
}

/** One draft file as a page, or null when anything about it is off. */
export function pageOf(id: string, raw: unknown): Omit<WikiPage, 'answer'> | null {
  const d = obj(raw);
  const { body, checksum } = d;
  if (d.v !== 1 || d.id !== id || typeof body !== 'string' || typeof checksum !== 'string') return null;
  if (!HEX64.test(checksum) || !body || body.length > MAX_BODY || hides(body)) return null;
  if (sha256Hex(body) !== checksum) return null;
  const c = obj(d.checks);
  const traps = obj(c.traps);
  const problems = list(d.problems)
    .map(String)
    .filter((p) => PROBLEMS.includes(p));
  return {
    id,
    title: clean(d.title, 120) || id,
    section: clean(d.section, 80),
    safety: d.safety !== false, // not said: treat it as safety
    state: d.state === 'ready' && list(d.problems).length === 0 ? 'ready' : 'held',
    problems,
    notes: NOTES.filter((n) => list(d.notes).includes(n)),
    score: Math.min(100, count(d.score)),
    round: count(d.round),
    made: time(d.made),
    checksum,
    body,
    sources: list(d.sources)
      .slice(0, 60)
      .flatMap((s) => {
        const x = obj(s);
        const url = typeof x.url === 'string' && /^https:\/\/[^\s<>"'`\\]{3,1900}$/.test(x.url) ? x.url : '';
        return [{ n: count(x.n), url, title: clean(x.title, 200), official: x.official === true }];
      }),
    checks: {
      sentences: count(c.sentences),
      one_source: count(c.one_source),
      clashes: count(c.clashes),
      traps_sent: count(traps.sent),
      traps_caught: count(traps.caught),
    },
  };
}

export function readPage(folder: string, id: string): WikiPage | null {
  if (!ID.test(id)) return null;
  const page = pageOf(id, readJson(inside(folder, 'out', 'drafts', `${id}.json`)));
  if (!page) return null;
  const a = obj(readJson(inside(folder, 'control', 'decisions', `${id}.json`)));
  const answered = a.checksum === page.checksum && (a.answer === 'yes' || a.answer === 'no');
  return { ...page, answer: answered ? (a.answer as 'yes' | 'no') : null };
}

/** GET /v1/flows/wiki-pages. Safety pages first, then the ones ready to read, then by name. */
export function wikiView(fwHome: string, stopped: () => boolean) {
  const folder = wikiFolder(fwHome);
  if (!folder) return { key: FLOW_KEY, configured: false as const };
  const drafts = inside(folder, 'out', 'drafts');
  const pages: WikiPageRow[] = [];
  let unreadable = 0;
  const names = isRealDir(drafts) ? readdirSync(drafts).filter((n) => n.endsWith('.json')) : [];
  for (const name of names.slice(0, MAX_PAGES)) {
    const p = readPage(folder, name.slice(0, -5));
    if (!p) {
      unreadable++;
      continue;
    }
    const { body: _body, sources: _sources, checks: _checks, ...row } = p;
    pages.push(row);
  }
  pages.sort(
    (a, b) =>
      Number(b.state === 'ready') - Number(a.state === 'ready') ||
      Number(b.safety) - Number(a.safety) ||
      a.title.localeCompare(b.title),
  );
  let stop = true;
  try {
    stop = stopped();
  } catch {
    /* unknown counts as stopped */
  }
  return {
    key: FLOW_KEY,
    configured: true as const,
    status: statusOf(readJson(inside(folder, 'out', 'status', 'status.json'))),
    paused: ownerPaused(fwHome),
    stopped: stop,
    pages,
    unreadable,
  };
}

export type WikiErrorCode = 'not_found' | 'invalid' | 'conflict' | 'stale_hash' | 'kill_switch_engaged';
export class WikiError extends Error {
  readonly code: WikiErrorCode;
  constructor(code: WikiErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

interface By {
  fwHome: string;
  writer: Writer;
  stopped: () => boolean;
  session: { id: string };
}
const record = (o: By, payload: Obj): void => {
  o.writer.appendEvent({
    type: 'system.config_changed',
    actor_kind: 'owner',
    actor_id: ownerId(o.writer),
    payload: { component: 'wiki_pages', session_id: o.session.id, ...payload },
  });
};

/** The Owner's pause or resume. Takes effect before the program's next question to the AI. */
export function setPaused(o: By, body: Obj): { paused: boolean } {
  if (typeof body.paused !== 'boolean') throw new WikiError('invalid', 'paused must be true or false');
  if (!wikiFolder(o.fwHome)) throw new WikiError('not_found', 'the wiki writer is not set up');
  record(o, { paused: body.paused });
  writeJsonAtomic(inside(o.fwHome, FLOW_KEY, 'state.json'), { paused: body.paused });
  syncPause(o);
  return { paused: body.paused };
}

/**
 * The Owner's yes or no to one page. `checksum` is the one that was on screen: if the page has changed since,
 * nothing is written. A held page can be turned down but never approved, and nothing is approved while
 * FlowWeb is stopped. A yes keeps the page as it was read in control/approved/; a later no to that same text
 * takes it away again.
 */
export function answerPage(o: By, id: string, body: Obj): { id: string; answer: 'yes' | 'no' } {
  const answer = body.answer;
  if (answer !== 'yes' && answer !== 'no') throw new WikiError('invalid', 'answer must be yes or no');
  const folder = wikiFolder(o.fwHome);
  const draft = folder && ID.test(id) ? readJson(inside(folder, 'out', 'drafts', `${id}.json`)) : null;
  const page = pageOf(id, draft);
  if (!folder || !page) throw new WikiError('not_found', 'there is no such page to answer');
  if (body.checksum !== page.checksum)
    throw new WikiError('stale_hash', 'this page has changed since you opened it. Read it again');
  if (answer === 'yes' && page.state !== 'ready')
    throw new WikiError('conflict', 'this page is held by its own checks and cannot be approved');
  if (answer === 'yes' && o.stopped())
    throw new WikiError('kill_switch_engaged', 'FlowWeb is stopped or paused; nothing can be approved');
  // Written down first: an answer that is not on record must not count.
  record(o, { page: id, answer, checksum: page.checksum });
  const at = nowIso(new Date());
  const approved = inside(folder, 'control', 'approved');
  const kept = inside(approved, `${id}.json`);
  if (answer === 'no' && obj(obj(readJson(kept)).approved).checksum === page.checksum) unlinkSync(kept);
  if (
    answer === 'yes' &&
    !writeControl(approved, `${id}.json`, {
      ...obj(draft),
      approved: { at: at.slice(0, 10), checksum: page.checksum },
    })
  )
    throw new WikiError('conflict', 'the page could not be kept: the approved folder is missing');
  if (
    !writeControl(inside(folder, 'control', 'decisions'), `${id}.json`, {
      v: 1,
      id,
      checksum: page.checksum,
      answer,
      at,
    })
  )
    throw new WikiError('conflict', 'the answer could not be written: the decisions folder is missing');
  return { id, answer };
}
