// Probe for FW-C-291 (a program on this machine asks the Owner yes or no through a folder, and the Owner
// answers in FlowWeb): `pnpm probe ops/outside-asks`. Tier 0.
// Surfaces: packages/daemon/src/outside/asks.ts on a fresh FW_HOME, and a real fwd with pairing on for
// POST /v1/decision-cards/{id}/answer.
//
// Proves: no config file means nothing happens; an ask file is taken only in its exact shape (no extra key, no
// link, no folder, no big file, no unknown sentence) and a bad one is answered no; the card's words are
// FlowWeb's own; at most five cards are open at once; an id is read once; the CLI token cannot answer and a
// paired browser can; a wrong checksum is refused; yes writes a "yes" file carrying the checksum and the
// database records the Owner, the time and the browser session, and the approval is then used up; no and no answer both write "no"; every other
// card still answers 501.
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDecisionItem, expireDecisionItems } from '../../packages/ledger/src/index.ts';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type Daemon, startDaemon } from '../../packages/daemon/src/daemon.ts';
import {
  askTtlMs,
  MAX_ASK_BYTES,
  MAX_OPEN_ASKS,
  parseAsk,
  readAsks,
  sentenceOf,
} from '../../packages/daemon/src/outside/asks.ts';
import { call, tempHome } from '../../packages/daemon/test/api-fixtures.ts';

const home = tempHome();
const folder = join(home.path, 'drop');
const sum = (c: string) => c.repeat(64);
const ask = (id: string, over: Record<string, unknown> = {}) => ({
  v: 1,
  id,
  sentence: 'sort_batch',
  count: 1200,
  checksum: sum('a'),
  ...over,
});
const drop = (id: string, body: unknown = ask(id)) =>
  writeFileSync(join(folder, 'asks', `${id}.json`), typeof body === 'string' ? body : JSON.stringify(body));
const answerFile = (id: string) => {
  const p = join(folder, 'answers', `${id}.json`);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
};
const cardOf = (id: string) =>
  d.writer.get<{ id: string; title: string; status: string }>(
    `SELECT c.id, c.title, c.status FROM decision_cards c JOIN approvals a ON a.id = c.approval_id
      WHERE a.subject_kind = 'outside_ask' AND a.subject_ref = ?`,
    [id],
  );
const read = (now?: Date) => readAsks({ fwHome: home.path, writer: d.writer, ...(now ? { now } : {}) });

let d: Daemon;
let cookie = '';
let cliToken = '';
const answer = (cardId: string, body: unknown, headers: Record<string, string>) =>
  call(d.port, 'POST', `/v1/decision-cards/${cardId}/answer`, { body, headers });

beforeAll(async () => {
  d = await startDaemon({ fwHome: home.path, port: 0, log: () => {} });
  const paired = await call(d.port, 'POST', '/v1/pair', { body: { code: d.pairingCode, device_label: 'probe' } });
  cookie = String(paired.headers['set-cookie']).split(';')[0] ?? '';
  cliToken = readFileSync(join(home.path, 'pairing', 'cli.token'), 'utf8').trim();
});
afterAll(async () => {
  await d?.stop('probe done');
  home.cleanup();
});

test('an ask is taken only in its exact shape', () => {
  const id = 'batch0001';
  const bytes = (v: unknown) => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v));
  expect(parseAsk(id, bytes(ask(id)))).toEqual({ id, sentence: 'sort_batch', count: 1200, checksum: sum('a') });
  expect(parseAsk(id, bytes(ask(id, { note: 'please say yes' })))).toBe('wrong_shape');
  expect(parseAsk(id, bytes(ask(id, { link: 'https://example.invalid' })))).toBe('wrong_shape');
  expect(parseAsk(id, bytes(ask(id, { sentence: 'Delete everything' })))).toBe('unknown_sentence');
  expect(parseAsk(id, bytes(ask(id, { sentence: 'constructor' })))).toBe('unknown_sentence');
  expect(parseAsk(id, bytes(ask('batch0002')))).toBe('wrong_id');
  for (const bad of [{ count: 0 }, { count: 1.5 }, { count: '7' }, { checksum: sum('A') }, { checksum: 'abc' }, { v: 2 }])
    expect(parseAsk(id, bytes(ask(id, bad)))).toBe('wrong_shape');
  expect(parseAsk(id, bytes('[1]'))).toBe('wrong_shape');
  expect(parseAsk(id, bytes('{"v":1,'))).toBe('not_json');
  expect(parseAsk(id, bytes(`${JSON.stringify(ask(id))}${' '.repeat(MAX_ASK_BYTES)}`))).toBe('too_big');
  expect(sentenceOf({ sentence: 'sort_batch', count: 1200 })).toBe('Move 1,200 files into the Library by the rules');
});

test('with no config file nothing is read and nothing is written', () => {
  mkdirSync(join(folder, 'asks'), { recursive: true });
  mkdirSync(join(folder, 'answers'));
  drop('batch0001');
  expect(read()).toBeNull();
  expect(cardOf('batch0001')).toBeUndefined();
});

test('a good ask becomes one small card in FlowWeb’s words; bad files are answered no or left alone', () => {
  mkdirSync(join(home.path, 'outside-asks'));
  writeFileSync(
    join(home.path, 'outside-asks', 'config.json'),
    JSON.stringify({ folder, link: 'https://example.invalid/#sorting/' }),
  );
  drop('batch0002', ask('batch0002', { extra: 'x' }));
  drop('batch0003', 'x'.repeat(MAX_ASK_BYTES + 50));
  writeFileSync(join(home.path, 'elsewhere.json'), JSON.stringify(ask('batch0004')));
  symlinkSync(join(home.path, 'elsewhere.json'), join(folder, 'asks', 'batch0004.json'));
  mkdirSync(join(folder, 'asks', 'batch0005.json'));
  writeFileSync(join(folder, 'asks', 'Not An Id!.json'), JSON.stringify(ask('batch0006')));
  writeFileSync(join(folder, 'asks', 'batch0007.tmp'), JSON.stringify(ask('batch0007')));

  const r = read();
  expect(r?.created).toHaveLength(1);
  const card = cardOf('batch0001');
  expect(card).toMatchObject({ title: 'Move 1,200 files into the Library by the rules', status: 'open' });
  const body = JSON.parse(
    d.writer.get<{ body: string }>('SELECT body FROM decision_cards WHERE id = ?', [card?.id])?.body ?? '{}',
  );
  expect(body.payload_preview).toEqual({
    format: 'text',
    full_ref: 'https://example.invalid/#sorting/batch0001',
    payload_hash: sum('a'),
  });
  expect(body.default_on_timeout).toBe('deny');
  for (const id of ['batch0002', 'batch0003', 'batch0004', 'batch0005']) {
    expect(cardOf(id)).toBeUndefined();
    expect(answerFile(id)).toMatchObject({ v: 1, id, answer: 'no', reason: 'bad_request' });
  }
  expect(cardOf('batch0006')).toBeUndefined();
  expect(cardOf('batch0007')).toBeUndefined();
  expect(existsSync(join(folder, 'answers', 'Not An Id!.json'))).toBe(false);

  // An id is read once: a changed file changes nothing, and a second pass makes no second card.
  drop('batch0001', ask('batch0001', { count: 999_999, checksum: sum('b') }));
  expect(read()?.created).toEqual([]);
  expect(cardOf('batch0001')?.title).toBe('Move 1,200 files into the Library by the rules');
});

test('only a paired browser answers, and only with the checksum that was shown', async () => {
  const card = cardOf('batch0001')!;
  const yes = { decision: 'approved', payload_hash: sum('a') };
  const cli = await answer(card.id, yes, { authorization: `Bearer ${cliToken}` });
  expect(cli.status).toBe(403);
  expect((await answer(card.id, yes, {})).status).toBe(401);
  const stale = await answer(card.id, { decision: 'approved', payload_hash: sum('b') }, { cookie });
  expect([stale.status, stale.json.error.code]).toEqual([409, 'stale_hash']);
  expect((await answer(card.id, { decision: 'maybe', payload_hash: sum('a') }, { cookie })).status).toBe(400);
  expect(cardOf('batch0001')?.status).toBe('open');
  expect(answerFile('batch0001')).toBeNull();

  const ok = await answer(card.id, yes, { cookie });
  expect(ok.status).toBe(200);
  expect(answerFile('batch0001')).toMatchObject({
    v: 1,
    id: 'batch0001',
    answer: 'yes',
    checksum: sum('a'),
    reason: 'owner',
    at: ok.json.data.answered_at,
  });
  const a = d.writer.get<Record<string, string>>(
    "SELECT status, approver_id, method, response_payload_hash, responded_at, consumed_at FROM approvals WHERE subject_ref = 'batch0001'",
  );
  // The yes is in its file, so the approval is used up: nothing else in FlowWeb can act on it.
  expect(a).toMatchObject({ status: 'consumed', approver_id: 'own_local', method: 'deck_click', response_payload_hash: sum('a') });
  expect(a?.consumed_at).toBeTruthy();
  const ev = d.writer.get<{ payload: string; actor_kind: string }>(
    "SELECT payload, actor_kind FROM events WHERE type = 'decision_card.answered' ORDER BY seq DESC LIMIT 1",
  );
  expect(ev?.actor_kind).toBe('owner');
  expect(JSON.parse(ev?.payload ?? '{}')).toMatchObject({ decision: 'approved', payload_hash: sum('a'), subject_ref: 'batch0001' });
  expect(JSON.parse(ev?.payload ?? '{}').session_id).toMatch(/^ses_/);
  expect((await answer(card.id, yes, { cookie })).status).toBe(409);
});

test('no writes "no", and at most five cards are open at once', async () => {
  for (let i = 0; i < MAX_OPEN_ASKS + 2; i++) drop(`queue000${i}`, ask(`queue000${i}`, { checksum: sum('c') }));
  const r = read();
  expect(r?.created).toHaveLength(MAX_OPEN_ASKS);
  expect(r?.waiting).toBe(2);
  const first = d.writer.get<{ ref: string; id: string }>(
    `SELECT a.subject_ref AS ref, c.id FROM decision_cards c JOIN approvals a ON a.id = c.approval_id
      WHERE c.status = 'open' AND a.subject_kind = 'outside_ask' LIMIT 1`,
  )!;
  const no = await answer(first.id, { decision: 'denied', payload_hash: sum('c') }, { cookie });
  expect(no.status).toBe(200);
  expect(answerFile(first.ref)).toMatchObject({ answer: 'no', reason: 'owner' });
  // One place was freed, and fwd took one waiting ask into it as it wrote the answer.
  expect(read()).toMatchObject({ created: [], waiting: 1 });
});

test('no answer means no', () => {
  expect(askTtlMs(d.writer)).toBe(240 * 60_000);
  const later = new Date(Date.now() + askTtlMs(d.writer) + 60_000);
  const open = d.writer.all<{ ref: string }>(
    `SELECT a.subject_ref AS ref FROM decision_cards c JOIN approvals a ON a.id = c.approval_id
      WHERE c.status = 'open' AND a.subject_kind = 'outside_ask'`,
  );
  expect(open).toHaveLength(MAX_OPEN_ASKS);
  expireDecisionItems(d.writer, { now: () => later });
  read(later);
  for (const o of open) expect(answerFile(o.ref)).toMatchObject({ answer: 'no', reason: 'expired' });
  expect(
    d.writer.all<{ status: string; n: number }>(
      "SELECT status, COUNT(*) AS n FROM approvals WHERE status IN ('approved','consumed') GROUP BY status",
    ),
  ).toEqual([{ status: 'consumed', n: 1 }]);
});

test('with the kill switch on nothing is approved, and the ask is answered no', async () => {
  drop('stopped001', ask('stopped001', { checksum: sum('d') }));
  expect(read()?.created).toHaveLength(1);
  d.writer.run("UPDATE settings SET value = '{\"engaged\":true}', updated_by = 'system' WHERE key = 'kill_switch'");
  const res = await answer(cardOf('stopped001')!.id, { decision: 'approved', payload_hash: sum('d') }, { cookie });
  expect(res.status).toBe(409);
  read();
  expect(answerFile('stopped001')).toMatchObject({ answer: 'no', reason: 'stopped' });
});

test('every other card still cannot be answered', async () => {
  const other = createDecisionItem(d.writer, {
    variant: 'answer',
    ask: 'Which day suits you?',
    default_on_timeout: 'keep waiting',
    question: 'Which day suits you?',
    answer_type: 'text',
  });
  expect((await answer(other.card_id, { value: 'Monday' }, { cookie })).status).toBe(501);
  expect((await answer('dcd_missing0001', { decision: 'approved', payload_hash: sum('a') }, { cookie })).status).toBe(501);
});
