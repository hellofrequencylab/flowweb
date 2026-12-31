// Wiki pages (FW-C-293): progress, pause and the Owner's yes or no for a program on this machine that writes
// the pages of an offline wiki with a local AI. The program is not FlowWeb and holds no FlowWeb token. The two
// only meet in a folder, and each side writes its own part of it:
//
//   $FW_HOME/wiki-pages/config.json   { "folder": "/absolute/path" }   absent: off, nothing read or written
//   <folder>/out/status/status.json   written by the program: counts and one word from WHY
//   <folder>/out/drafts/<id>.json     written by the program: one page waiting to be read
//   <folder>/out/ideas/ideas.json      written by the program: titles it suggests, nothing looked up yet
//   <folder>/control/titles/<id>.json  written here: the yes or no to such a title
//   <folder>/control/pause/state.json written here: { "v": 1, "paused": true | false }
//   <folder>/control/decisions/<id>.json   written here: the yes or no, bound to everything the page showed
//   <folder>/control/approved/<id>.json    written here on a yes: the page as it was read. The program that wrote
//                                          the page cannot write here, so it cannot approve its own work
//
// Everything in out/ is hostile input: its words began on the open internet. Files are opened without following
// links, sizes are capped, shapes are checked, and the text is only ever shown as plain text. A page whose
// checksum does not match its text, or that holds a character nobody can see, is not shown at all.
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
/** Smaller than what is kept, so a page that could be approved can always be taken back. */
const MAX_DRAFT = 524_288;
const MAX_BODY = 200_000;
const MAX_PAGES = 1_000;
const MAX_SOURCES = 60;
const ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const HEX64 = /^[0-9a-f]{64}$/;
/** What nobody sees or what turns the reading direction: control, format, private and half characters, line and
 *  paragraph separators, fillers, joiners and variation marks. A page with one of these anywhere is not shown.
 *  New line is fine. */
const HIDDEN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: finding control characters is what it is for
  /\u034f|[\u{e0100}-\u{e01ef}]|[\u0000-\u0009\u000b-\u001f\u007f-\u009f\p{Cf}\p{Cs}\p{Co}\u2028\u2029\u115f\u1160\u3164\uffa0]/u;
/** Names that lead into a house or to this machine, not to a public website. */
const HOUSE =
  /\.(?:local|localhost|localdomain|lan|home|internal|intranet|private|corp|arpa|test|example|invalid|onion|ts\.net)$/;
/** The only reasons the program may give for not working, and the only problems a page may have. */
const WHY =
  'paused quiet_hours daily_limit too_warm someone_else low_memory ai_away disk_full nothing_due no_index enough_waiting'.split(
    ' ',
  );
const PROBLEMS = 'nothing_held challenger_not_trusted key_fact_clash no_key_facts key_fact_unsure'.split(' ');
/** Where the evidence is weaker than it looks. Shown beside the page before the Owner answers. */
const NOTES =
  'facts_changed no_official_source few_official_sources official_unread fact_wikipedia_only'.split(' ');
const MAX_CHANGES = 200;
const MAX_TITLES = 20;
/** Letters and plain marks only, so a title can hold no web address or markup. It can still be any sentence: the Owner reads it. */
const TITLE = /^[A-Z][A-Za-z ,'()-]{3,79}$/;
const COUNTS = ['pages', 'written', 'approved', 'waiting', 'held'] as const;

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const count = (x: unknown): number =>
  Number.isSafeInteger(x) && (x as number) >= 0 && (x as number) <= 1_000_000 ? (x as number) : 0;
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string => (typeof x === 'string' ? x : '');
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
  /** sha256 of the body alone: what the program and later readers compare. */
  checksum: string;
  /** sha256 of everything shown, made here from what was read. An answer has to name it. */
  seal: string;
  /** 'correction': made from a text that is in the wiki. 'new': a page of its own. */
  kind: 'new' | 'correction';
  /** The Owner's answer to exactly this page, if there is one. */
  answer: 'yes' | 'no' | null;
}
export interface WikiPage extends WikiPageRow {
  body: string;
  sources: {
    n: number;
    /** web: a public address. shelf: a document on this machine. refused: an address that is not shown. */
    kind: 'web' | 'shelf' | 'refused';
    /** Empty unless kind is web. */
    url: string;
    title: string;
    publisher: string;
    licence: string;
    official: boolean;
    fetched: string | null;
  }[];
  /** sha256 of the wiki's text this one was made from, or null. The wiki takes a correction only while it has that text. */
  base: string | null;
  /** What the program says it changed. FlowWeb does not have the old page, so it cannot tell if this is all. An empty
   *  `old` is a new part. Each `new` really is in the body. */
  changes: { old: string; new: string; url: string }[];
  /** How many sources are not in the list above, because there were too many. */
  sources_cut: number;
  checks: {
    sentences: number;
    one_source: number;
    clashes: number;
    traps_sent: number;
    traps_caught: number;
  };
}

/** The address of a public website, or '' for anything else: no sign-ins, ports, numbers or names in a house. */
function publicUrl(x: unknown): string {
  if (typeof x !== 'string' || x.length > 1900 || HIDDEN.test(x)) return '';
  try {
    const u = new URL(x);
    const named = /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(u.hostname) && !HOUSE.test(u.hostname);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && named ? u.href : '';
  } catch {
    return '';
  }
}

function readJson(path: string, most = MAX_FILE): unknown {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > most) return null;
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
  if (s.v !== 1 || !at || !['working', 'waiting', 'paused'].includes(str(s.state))) return null;
  const c = obj(s.counts);
  return {
    at,
    state: s.state as WikiStatus['state'],
    why: WHY.includes(str(s.why)) ? str(s.why) : '',
    now: HIDDEN.test(str(s.now)) ? '' : clean(s.now, 120),
    minutes_today: count(s.minutes_today),
    counts: Object.fromEntries(COUNTS.map((k) => [k, count(c[k])])) as WikiStatus['counts'],
  };
}

/** One draft file as a page, or null when anything about it is off. */
export function pageOf(id: string, raw: unknown): Draft | null {
  const d = obj(raw);
  const { body, checksum } = d;
  if (d.v !== 1 || d.id !== id || typeof body !== 'string' || typeof checksum !== 'string') return null;
  if (!HEX64.test(checksum) || !body || body.length > MAX_BODY || HIDDEN.test(body)) return null;
  if (sha256Hex(body) !== checksum) return null;
  const named = list(d.sources)
    .map(obj)
    .flatMap((x) => [x.title, x.publisher, x.licence]);
  if ([d.title, d.section, ...named].some((x) => HIDDEN.test(str(x)))) return null;
  // A text it does not name rightly, or a change that is not in the page, could make the Owner say yes to something else.
  const base = d.base === undefined || d.base === null ? null : str(d.base);
  if (base !== null && !HEX64.test(base)) return null;
  const changes = list(d.changes)
    .map(obj)
    .map((x) => ({ old: str(x.old), new: str(x.new), url: publicUrl(x.url) }));
  if (changes.length > MAX_CHANGES || (base === null) !== (changes.length === 0)) return null;
  if (changes.some((x) => !x.new || HIDDEN.test(x.old + x.new) || !body.includes(x.new))) return null;
  const c = obj(d.checks);
  const traps = obj(c.traps);
  const problems = PROBLEMS.filter((p) => list(d.problems).includes(p));
  const notes = NOTES.filter((n) => list(d.notes).includes(n));
  // A word this version does not know is still said to be there.
  if (d.notes !== undefined && !(Array.isArray(d.notes) && d.notes.every((n) => NOTES.includes(str(n)))))
    notes.push('other');
  const page: Omit<Draft, 'seal'> = {
    id,
    title: clean(d.title, 120) || id,
    section: clean(d.section, 80),
    safety: d.safety !== false, // not said: treat it as safety
    state: d.state === 'ready' && Array.isArray(d.problems) && d.problems.length === 0 ? 'ready' : 'held',
    problems,
    notes,
    score: Math.min(100, count(d.score)),
    round: count(d.round),
    made: time(d.made),
    checksum,
    kind: base ? 'correction' : 'new',
    base,
    changes,
    body,
    sources: list(d.sources)
      .slice(0, MAX_SOURCES)
      .map(obj)
      .map((x) => ({ x, url: publicUrl(x.url) }))
      .map(({ x, url }) => ({
        n: count(x.n),
        // Read off the address itself: what the file says about it does not count.
        kind: url
          ? ('web' as const)
          : str(x.url).startsWith('shelf:')
            ? ('shelf' as const)
            : ('refused' as const),
        url,
        title: clean(x.title, 200),
        publisher: clean(x.publisher, 120),
        licence: clean(x.licence, 120),
        official: x.official === true,
        fetched: time(x.fetched),
      })),
    sources_cut: Math.max(0, list(d.sources).length - MAX_SOURCES),
    checks: {
      sentences: count(c.sentences),
      one_source: count(c.one_source),
      clashes: count(c.clashes),
      traps_sent: count(traps.sent),
      traps_caught: count(traps.caught),
    },
  };
  return { ...page, seal: sha256Hex(JSON.stringify(page)) };
}

type Draft = Omit<WikiPage, 'answer'>;
/** What each draft file held, for as long as the file is the same one: every look would read them all otherwise. */
const seen = new Map<string, { mark: string; page: Draft | null }>();

function readDraft(folder: string, id: string): Draft | null {
  if (!ID.test(id)) return null;
  const path = inside(folder, 'out', 'drafts', `${id}.json`);
  let mark: string;
  try {
    const st = lstatSync(path);
    mark = [st.ino, st.size, st.mtimeMs, st.ctimeMs].join(' ');
  } catch {
    seen.delete(path);
    return null;
  }
  const kept = seen.get(path);
  if (kept?.mark === mark) return kept.page;
  const page = pageOf(id, readJson(path, MAX_DRAFT));
  if (seen.size >= 2 * MAX_PAGES) seen.clear();
  seen.set(path, { mark, page });
  return page;
}

export function readPage(folder: string, id: string): WikiPage | null {
  const page = readDraft(folder, id);
  if (!page) return null;
  const a = obj(readJson(inside(folder, 'control', 'decisions', `${id}.json`)));
  const answered = a.seal === page.seal && (a.answer === 'yes' || a.answer === 'no');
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
    const {
      body: _body,
      sources: _sources,
      sources_cut: _cut,
      checks: _checks,
      base: _base,
      changes: _changes,
      ...row
    } = p;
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
    titles: readTitles(folder),
  };
}

export interface WikiTitle {
  id: string;
  title: string;
  /** Titles of pages whose sources name this subject. */
  from: string[];
  /** How many such pages there are. */
  pages: number;
}

/** The id a title has, on both sides: a made-up pair of id and title fits neither. */
const titleId = (title: string): string =>
  `new-${title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '')}-${sha256Hex(title).slice(0, 6)}`;

/** The suggested titles that have no answer yet. */
export function readTitles(folder: string): WikiTitle[] {
  const out = new Map<string, WikiTitle>();
  for (const x of list(obj(readJson(inside(folder, 'out', 'ideas', 'ideas.json'))).ideas).slice(0, 200)) {
    const i = obj(x);
    const title = str(i.title);
    if (out.size >= MAX_TITLES || !TITLE.test(title) || i.id !== titleId(title)) continue;
    if (obj(readJson(inside(folder, 'control', 'titles', `${i.id}.json`))).answer) continue;
    out.set(i.id, {
      id: i.id,
      title,
      from: list(i.from)
        .filter((f) => typeof f === 'string' && !HIDDEN.test(f))
        .slice(0, 8)
        .map((f) => clean(f, 120)),
      pages: count(i.pages),
    });
  }
  return [...out.values()];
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
 * The Owner's yes or no to one page. `seal` is the one that was on screen and stands for everything shown there: if
 * any of it has changed since, nothing is written. A held page can be turned down but never approved, and nothing is approved while
 * FlowWeb is stopped. A yes keeps the page as it was read in control/approved/; a later no to that same text
 * takes it away again.
 */
export function answerPage(o: By, id: string, body: Obj): { id: string; answer: 'yes' | 'no' } {
  const answer = body.answer;
  if (answer !== 'yes' && answer !== 'no') throw new WikiError('invalid', 'answer must be yes or no');
  const folder = wikiFolder(o.fwHome);
  const page = folder ? readDraft(folder, id) : null;
  if (!folder || !page) throw new WikiError('not_found', 'there is no such page to answer');
  if (body.seal !== page.seal)
    throw new WikiError('stale_hash', 'this page has changed since you opened it. Read it again');
  if (answer === 'yes' && page.state !== 'ready')
    throw new WikiError('conflict', 'this page is held by its own checks and cannot be approved');
  if (answer === 'yes' && o.stopped())
    throw new WikiError('kill_switch_engaged', 'FlowWeb is stopped or paused; nothing can be approved');
  // Written down first: an answer that is not on record must not count.
  record(o, { page: id, answer, checksum: page.checksum, seal: page.seal });
  const at = nowIso(new Date());
  const approved = inside(folder, 'control', 'approved');
  const kept = inside(approved, `${id}.json`);
  if (answer === 'no' && obj(obj(readJson(kept)).approved).checksum === page.checksum) unlinkSync(kept);
  // Only what was shown is kept, in the draft's own form. Anything else the file held was never read by the Owner.
  const { seal, checks, ...shown } = page;
  const { traps_sent: sent, traps_caught: caught, ...counts } = checks;
  if (
    answer === 'yes' &&
    !writeControl(approved, `${id}.json`, {
      v: 1,
      ...shown,
      checks: { ...counts, traps: { sent, caught } },
      approved: { at: at.slice(0, 10), checksum: page.checksum, seal },
    })
  )
    throw new WikiError('conflict', 'the page could not be kept: the approved folder is missing');
  if (
    !writeControl(inside(folder, 'control', 'decisions'), `${id}.json`, {
      v: 1,
      id,
      checksum: page.checksum,
      seal,
      answer,
      at,
    })
  )
    throw new WikiError('conflict', 'the answer could not be written: the decisions folder is missing');
  return { id, answer };
}

/**
 * The Owner's yes or no to a suggested title. Only a yes lets the program look the subject up on the internet. `safety`
 * says if a mistake on such a page could hurt someone; a page about safety waits until its index has checked facts.
 */
export function answerTitle(o: By, id: string, body: Obj): { id: string; answer: 'yes' | 'no' } {
  const { answer, safety } = body;
  if (answer !== 'yes' && answer !== 'no') throw new WikiError('invalid', 'answer must be yes or no');
  if (typeof safety !== 'boolean') throw new WikiError('invalid', 'safety must be true or false');
  const folder = wikiFolder(o.fwHome);
  const idea = folder ? readTitles(folder).find((t) => t.id === id && t.title === body.title) : undefined;
  if (!folder || !idea) throw new WikiError('not_found', 'there is no such title to answer');
  if (answer === 'yes' && o.stopped())
    throw new WikiError('kill_switch_engaged', 'FlowWeb is stopped or paused; nothing can be approved');
  record(o, { title: idea.title, title_id: id, answer, safety });
  const kept = { v: 1, id, title: idea.title, answer, safety, at: nowIso(new Date()) };
  if (!writeControl(inside(folder, 'control', 'titles'), `${id}.json`, kept))
    throw new WikiError('conflict', 'the answer could not be written: the titles folder is missing');
  return { id, answer };
}
