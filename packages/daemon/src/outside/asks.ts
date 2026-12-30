// Outside asks (FW-C-291): a program on this machine that is not FlowWeb asks the Owner for a yes or no
// by dropping a small file in a folder, and reads the answer from a file FlowWeb writes. No token is
// shared and the program never talks to fwd's port.
//
//   $FW_HOME/outside-asks/config.json   { "folder": "/absolute/path", "link": "https://..." }   absent: off
//   <folder>/asks/<id>.json             written by the outside program, only read here
//   <folder>/answers/<id>.json          written here, only read by the outside program
//
// An ask file is hostile input. It carries no words that reach the Owner: a key into SENTENCES below, a
// count, and a sha256 the outside program made of the list it holds. The Owner sees FlowWeb's own
// sentence, and, when the Owner's config names a `link`, that address with the ask's id on the end, so the
// full list can be opened where it lives. The card is an approve card behind a pending approval whose payload hash is that checksum,
// so the database's own rules hold: only the configured Owner approves, the answered hash must equal the
// asked one, an expired approval cannot be approved, and nothing is approved while the kill switch is on.
// No answer means no: an unanswered card expires and the answer file says no.
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  opendirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  writeSync,
} from 'node:fs';
import { isAbsolute } from 'node:path';
import { newId, nowIso, type Reader, sha256Hex, type Writer } from '@fw/eventlog';
import { createDecisionItem, ownerId } from '@fw/ledger';
import { inside } from '../fs-inside.ts';

/** The only sentences an ask can put in front of the Owner. `{n}` is the count from the file. */
export const SENTENCES: Record<string, { text: string; reversible: boolean }> = {
  sort_batch: { text: 'Move {n} files into the Library by the rules', reversible: true },
  suggested_batch: { text: 'Move {n} files the local AI matched to a rule', reversible: true },
};
export const MAX_ASK_BYTES = 1024;
export const MAX_OPEN_ASKS = 5;
export const MAX_FILES_PER_READ = 200;
export const SUBJECT_KIND = 'outside_ask';
const ASKER = { id: 'agt_outsideasks', name: 'Outside asks folder' } as const;
const SYSTEM = { actor_kind: 'system', actor_id: 'fwd.outside_asks' } as const;
const ID = /^[a-z0-9]{8,32}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const KEYS = ['checksum', 'count', 'id', 'sentence', 'v'];

export interface Ask {
  id: string;
  sentence: string;
  count: number;
  checksum: string;
}
export type AskRefusal = 'too_big' | 'not_json' | 'wrong_shape' | 'wrong_id' | 'unknown_sentence';

/** Reads `<fwHome>/outside-asks/config.json`. Null (off) when it is missing or names no absolute folder. */
export function loadAsksConfig(fwHome: string): { folder: string; link?: string } | null {
  try {
    const v = JSON.parse(readFileSync(inside(fwHome, 'outside-asks', 'config.json'), 'utf8')) as {
      folder?: unknown;
      link?: unknown;
    };
    if (typeof v.folder !== 'string' || !isAbsolute(v.folder)) return null;
    const link =
      typeof v.link === 'string' && /^https:\/\/[a-z0-9.-]+\/[\w\-./#]*$/.test(v.link) ? v.link : undefined;
    return { folder: v.folder, ...(link ? { link } : {}) };
  } catch {
    return null;
  }
}

/** The ask in `bytes`, or why it is refused. `id` is the file's name without `.json`. Exact keys only. */
export function parseAsk(id: string, bytes: Uint8Array): Ask | AskRefusal {
  if (bytes.length > MAX_ASK_BYTES) return 'too_big';
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return 'not_json';
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'wrong_shape';
  const a = v as Record<string, unknown>;
  if (Object.keys(a).sort().join() !== KEYS.join()) return 'wrong_shape';
  if (a.v !== 1 || typeof a.checksum !== 'string' || !HEX64.test(a.checksum)) return 'wrong_shape';
  if (!Number.isSafeInteger(a.count) || (a.count as number) < 1 || (a.count as number) > 1_000_000)
    return 'wrong_shape';
  if (a.id !== id) return 'wrong_id';
  if (typeof a.sentence !== 'string' || !Object.hasOwn(SENTENCES, a.sentence)) return 'unknown_sentence';
  return { id, sentence: a.sentence, count: a.count as number, checksum: a.checksum };
}

/** The Owner's sentence for an ask: FlowWeb's words with the count, never text from the file. */
export function sentenceOf(a: Pick<Ask, 'sentence' | 'count'>): string {
  return (SENTENCES[a.sentence]?.text ?? '').replace('{n}', a.count.toLocaleString('en-US'));
}

const isRealDir = (p: string): boolean => {
  try {
    return lstatSync(p).isDirectory(); // lstat: a link to a folder is not a folder
  } catch {
    return false;
  }
};

/** The bytes of a plain file with one name, opened without following a link. Null for anything else. */
function readPlain(dir: string, name: string): Uint8Array | null {
  let fd: number | undefined;
  try {
    // inside() refuses a name that would leave the folder, whatever the caller checked before.
    fd = openSync(inside(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) return null;
    const buf = new Uint8Array(MAX_ASK_BYTES + 1);
    return buf.subarray(0, readSync(fd, buf, 0, buf.length, 0));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Writes `answers/<id>.json` once, whole (a temporary name, then a rename). An answer is never rewritten. */
function writeAnswer(folder: string, id: string, answer: Record<string, unknown>): boolean {
  if (!ID.test(id)) return false;
  const dir = inside(folder, 'answers');
  const path = inside(dir, `${id}.json`);
  if (!isRealDir(dir) || existsSync(path)) return false;
  const tmp = inside(dir, `.${id}.tmp-${process.pid}`);
  const fd = openSync(
    tmp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
    0o640,
  );
  try {
    writeSync(fd, `${JSON.stringify({ v: 1, id, ...answer })}\n`);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
  return true;
}

/** How long an ask stays open: the Owner's approval lifetime setting (4 hours unless changed). */
export function askTtlMs(r: Reader): number {
  const v = r.get<{ value: string }>(
    "SELECT value FROM settings WHERE key = 'approvals.default_ttl_minutes'",
  );
  const m = Number(v?.value);
  return (Number.isFinite(m) && m >= 1 ? m : 240) * 60_000;
}

const openCount = (r: Reader): number =>
  r.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM decision_cards c JOIN approvals a ON a.id = c.approval_id
      WHERE a.subject_kind = ? AND c.status IN ('open','snoozed')`,
    [SUBJECT_KIND],
  )?.n ?? 0;

/** Stores one ask as evidence, a pending approval bound to its checksum, and a small approve card. */
function createAsk(w: Writer, ask: Ask, now: Date, link?: string): string {
  return w.transaction((tx) => {
    if (!tx.get('SELECT 1 FROM agents WHERE id = ?', [ASKER.id]))
      // The asker is not an agent FlowWeb runs: registered (never active), lowest tier, no vendor.
      tx.run(
        "INSERT INTO agents(id, name, role, vendor, model, tier, status) VALUES (?, ?, 'worker', 'other', 'none', 'L0', 'registered')",
        [ASKER.id, ASKER.name],
      );
    const at = nowIso(now);
    const expires = nowIso(new Date(now.getTime() + askTtlMs(tx)));
    const body = JSON.stringify({ outside_ask: ask });
    const evb = newId('evb', now.getTime());
    tx.run(
      "INSERT INTO evidence_bundles(id, subject_kind, subject_ref, body, bundle_hash, captured_by) VALUES (?, ?, ?, ?, ?, 'kernel')",
      [evb, SUBJECT_KIND, ask.id, body, sha256Hex(body)],
    );
    const apr = newId('apr', now.getTime());
    const request = {
      id: apr,
      action_class: 'deploy_production',
      environment: 'production',
      tier: 'L3',
      subject: { kind: SUBJECT_KIND, ref: ask.id },
      payload_hash: ask.checksum,
      evidence_bundle_id: evb,
      requester_agent_id: ASKER.id,
      challenge: { required: false },
      step_up: { required: false },
      requested_at: at,
      expires_at: expires,
      default_on_timeout: 'deny',
      on_approve: { grant_kind: 'tool_scope', ttl_minutes: 60, single_use: true },
    };
    tx.run(
      `INSERT INTO approvals(id, action_class, environment, tier, subject_kind, subject_ref, payload_hash,
         evidence_bundle_id, requester_agent_id, request, requested_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        apr,
        request.action_class,
        request.environment,
        request.tier,
        SUBJECT_KIND,
        ask.id,
        ask.checksum,
        evb,
        ASKER.id,
        JSON.stringify(request),
        at,
        expires,
      ],
    );
    const text = sentenceOf(ask);
    const card = createDecisionItem(
      tx,
      {
        variant: 'approve',
        title: text,
        ask: `${text}?`,
        urgency: 'today',
        deadline: expires,
        default_on_timeout: 'deny',
        approval_id: apr,
        evidence_bundle_id: evb,
        headline: text,
        payload_preview: {
          format: 'text',
          full_ref: link ? `${link}${ask.id}` : `outside-ask:${ask.id}`,
          payload_hash: ask.checksum,
        },
        risk: {
          blast_radius: `${ask.count.toLocaleString('en-US')} files on this machine`,
          reversible: SENTENCES[ask.sentence]?.reversible === true,
          scan_status: 'warn', // nothing here was scanned
        },
        actions: ['approve', 'deny'],
      },
      { now: () => now },
    );
    tx.run('UPDATE approvals SET decision_card_id = ? WHERE id = ?', [card.card_id, apr]);
    tx.appendEvent({
      ...SYSTEM,
      type: 'approval.requested',
      idempotency_key: apr,
      payload: { approval_id: apr, card_id: card.card_id, subject_kind: SUBJECT_KIND, subject_ref: ask.id },
    });
    return card.card_id;
  });
}

export interface AsksRead {
  created: string[];
  refused: { id: string; why: AskRefusal }[];
  /** Asks left unread because MAX_OPEN_ASKS cards are already open. */
  waiting: number;
  answered: string[];
}

/**
 * One pass over the folder: every new, well-formed ask becomes a card (at most MAX_OPEN_ASKS open at once);
 * a badly formed one is answered no at once; then every answer the database holds and the folder lacks is
 * written. A file whose name is not `<id>.json` is not opened and gets no answer.
 */
export function readAsks(o: { fwHome: string; writer: Writer; now?: Date }): AsksRead | null {
  const cfg = loadAsksConfig(o.fwHome);
  if (!cfg) return null;
  const now = o.now ?? new Date();
  const out: AsksRead = { created: [], refused: [], waiting: 0, answered: [] };
  const asks = inside(cfg.folder, 'asks');
  if (isRealDir(cfg.folder) && isRealDir(asks)) {
    const dir = opendirSync(asks);
    try {
      let open = openCount(o.writer);
      for (let i = 0; i < MAX_FILES_PER_READ; i++) {
        const e = dir.readSync();
        if (!e) break;
        const id = e.name.endsWith('.json') ? e.name.slice(0, -5) : '';
        if (!ID.test(id) || existsSync(inside(cfg.folder, 'answers', `${id}.json`))) continue;
        if (
          o.writer.get('SELECT 1 FROM approvals WHERE subject_kind = ? AND subject_ref = ?', [
            SUBJECT_KIND,
            id,
          ])
        )
          continue; // an id is read once: what the card shows never changes
        const bytes = readPlain(asks, e.name);
        const ask = bytes ? parseAsk(id, bytes) : 'wrong_shape';
        if (typeof ask === 'string') {
          out.refused.push({ id, why: ask });
          writeAnswer(cfg.folder, id, {
            answer: 'no',
            checksum: null,
            reason: 'bad_request',
            at: nowIso(now),
          });
        } else if (open >= MAX_OPEN_ASKS) out.waiting++;
        else {
          out.created.push(createAsk(o.writer, ask, now, cfg.link));
          open++;
        }
      }
    } finally {
      dir.closeSync();
    }
  }
  out.answered = writeAnswers({ folder: cfg.folder, writer: o.writer, now });
  return out;
}

/**
 * Writes the answer file of every ask that has none yet and is answered, expired, or can no longer be
 * approved (the kill switch revokes a pending approval). Only an Owner's approval is a yes. Once a yes is in
 * its file the approval is marked consumed, so nothing else in FlowWeb can ever act on it. Returns the ids
 * whose file was written.
 */
export function writeAnswers(o: { folder: string; writer: Writer; now?: Date }): string[] {
  const rows = o.writer.all<{
    ref: string;
    id: string;
    card: string;
    approval: string;
    payload_hash: string;
    response_payload_hash: string | null;
    answered_at: string | null;
  }>(
    `SELECT a.subject_ref AS ref, a.id, c.status AS card, a.status AS approval, a.payload_hash,
            a.response_payload_hash, c.answered_at
       FROM approvals a JOIN decision_cards c ON c.approval_id = a.id
      WHERE a.subject_kind = ? AND (c.status IN ('answered','expired','withdrawn') OR a.status <> 'pending')
      ORDER BY c.created_at DESC, c.id LIMIT 500`,
    [SUBJECT_KIND],
  );
  const at = nowIso(o.now ?? new Date());
  const done: string[] = [];
  for (const r of rows) {
    const used = r.approval === 'consumed'; // a yes whose file was already written
    const yes =
      r.card === 'answered' &&
      (r.approval === 'approved' || used) &&
      r.response_payload_hash === r.payload_hash;
    const wrote = writeAnswer(o.folder, r.ref, {
      answer: yes ? 'yes' : 'no',
      checksum: r.payload_hash,
      reason: r.card === 'answered' ? 'owner' : r.card === 'expired' ? 'expired' : 'stopped',
      at: r.answered_at ?? at,
    });
    if (wrote) done.push(r.ref);
    if (r.approval === 'approved' && existsSync(inside(o.folder, 'answers', `${r.ref}.json`)))
      o.writer.transaction((tx) => {
        const n = tx.run(
          "UPDATE approvals SET status = 'consumed', consumed_at = ? WHERE id = ? AND status = 'approved'",
          [at, r.id],
        );
        if (n.changes > 0)
          tx.appendEvent({
            ...SYSTEM,
            type: 'approval.consumed',
            idempotency_key: `${r.id}:consumed`,
            payload: { approval_id: r.id, subject_kind: SUBJECT_KIND, subject_ref: r.ref },
          });
      });
  }
  return done;
}

/** True when the card was made from an outside ask: the only kind POST .../answer takes. */
export function isOutsideAsk(r: Reader, cardId: string): boolean {
  return (
    r.get(
      'SELECT 1 FROM decision_cards c JOIN approvals a ON a.id = c.approval_id WHERE c.id = ? AND a.subject_kind = ?',
      [cardId, SUBJECT_KIND],
    ) !== undefined
  );
}

export type AskErrorCode =
  | 'not_found'
  | 'not_outside'
  | 'conflict'
  | 'stale_hash'
  | 'kill_switch_engaged'
  | 'invalid';
export class AskError extends Error {
  readonly code: AskErrorCode;
  constructor(code: AskErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * The Owner's yes or no on an outside ask's card. `payload_hash` is the checksum that was on the Owner's
 * screen; it must be the one the ask was made with. Records who (the Owner, and which paired browser
 * session), when, and that checksum. Any other kind of card is `not_outside` and nothing is written.
 */
export function answerAsk(
  w: Writer,
  cardId: string,
  body: { decision?: unknown; payload_hash?: unknown },
  session: { id: string },
  now: Date = new Date(),
): { card_id: string; decision: 'approved' | 'denied'; answered_at: string } {
  return w.transaction((tx) => {
    const c = tx.get<{
      status: string;
      approval_id: string | null;
      subject_kind: string | null;
      subject_ref: string;
      payload_hash: string;
      approval_status: string;
      expires_at: string;
    }>(
      `SELECT c.status, c.approval_id, a.subject_kind, a.subject_ref, a.payload_hash, a.status AS approval_status,
              a.expires_at
         FROM decision_cards c LEFT JOIN approvals a ON a.id = c.approval_id WHERE c.id = ?`,
      [cardId],
    );
    if (!c) throw new AskError('not_found', `decision card ${cardId} does not exist`);
    if (c.subject_kind !== SUBJECT_KIND || !c.approval_id)
      throw new AskError('not_outside', 'only a card made from an outside ask is answered here');
    const decision = body.decision;
    if (decision !== 'approved' && decision !== 'denied')
      throw new AskError('invalid', 'decision must be approved or denied');
    const at = nowIso(now);
    if (c.status !== 'open' || c.approval_status !== 'pending' || at > c.expires_at)
      throw new AskError('conflict', 'this card is no longer open');
    if (body.payload_hash !== c.payload_hash)
      throw new AskError('stale_hash', 'the checksum sent is not the one this card was made with');
    const owner = ownerId(tx);
    const response = {
      approval_id: c.approval_id,
      decision,
      payload_hash: c.payload_hash,
      approver: { kind: 'owner', id: owner },
      method: 'deck_click',
      responded_at: at,
    };
    try {
      tx.run(
        `UPDATE approvals SET status = ?, decision = ?, approver_id = ?, method = 'deck_click', response = ?,
           response_payload_hash = ?, responded_at = ? WHERE id = ? AND status = 'pending'`,
        [decision, decision, owner, JSON.stringify(response), c.payload_hash, at, c.approval_id],
      );
    } catch (e) {
      if (/kill switch/.test((e as Error).message))
        throw new AskError('kill_switch_engaged', 'the kill switch is on; nothing can be approved');
      throw e;
    }
    tx.run(
      "UPDATE decision_cards SET status = 'answered', answer = ?, answered_by = ?, answered_at = ? WHERE id = ? AND status = 'open'",
      [JSON.stringify({ decision, payload_hash: c.payload_hash, session_id: session.id }), owner, at, cardId],
    );
    const who = { actor_kind: 'owner', actor_id: owner } as const;
    const payload = {
      approval_id: c.approval_id,
      card_id: cardId,
      decision,
      payload_hash: c.payload_hash,
      session_id: session.id,
      subject_ref: c.subject_ref,
    };
    tx.appendEvent({
      ...who,
      type: 'approval.responded',
      idempotency_key: `${c.approval_id}:responded`,
      payload,
    });
    tx.appendEvent({
      ...who,
      type: 'decision_card.answered',
      idempotency_key: `${cardId}:answered`,
      payload,
    });
    return { card_id: cardId, decision, answered_at: at };
  });
}
