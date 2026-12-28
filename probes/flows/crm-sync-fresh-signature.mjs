// Probe for FW-C-256 (every lead in a long daily CRM sync reaches Frequency, not only the first few minutes'):
// `pnpm probe flows/crm-sync-fresh-signature`. Tier 0.
// Surfaces: the daemon fwd on a fresh FW_HOME, a stand-in Frequency on 127.0.0.1 named by FW_FREQUENCY_URL,
// the credential file $FW_HOME/creds/crd_frequencyoutcomes and the drafts folder
// $FW_HOME/flows/neighborhood-activation/drafts/.
// Why: Frequency's /api/webhooks/flowweb-crm refuses (401) any post whose x-flowweb-timestamp is more than
// five minutes from its own clock (lib/flowweb/claim.ts verifySignature). On 2026-12-28 the daily sync posted
// 206 drafts one after another and stamped every post with the time the run began, so once the run passed
// five minutes every later post was refused: 56 synced, 149 failed "Frequency answered 401".
// The surface this probe expects: each post fwd sends carries the time it is sent, so a post made late in a
// slow run is as fresh as the first one.
// Proves: with a Frequency that takes two seconds to answer each post, every one of three email drafts posted
// by the start-up sync carries a timestamp within one second of when it arrived, and all three record synced.
import { createHmac } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { check, DAEMON_BIN, freshHome, killAndWait, probe, spawnTs, waitFor } from '../c0/_lib.mjs';

const NAME = 'flows/crm-sync-fresh-signature';
const KEY = 'neighborhood-activation';
const SECRET = 'probe-secret-not-real-0123456789abcdef';
const HANDLE = 'crd_frequencyoutcomes';
const ANSWER_AFTER_MS = 2000;
const kids = [];

function freePort() {
  return new Promise((ok) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
}

/** A slow stand-in Frequency: records how old each post's timestamp is when it arrives, then answers late. */
async function slowFrequency() {
  const seen = [];
  const port = await freePort();
  const server = createHttpServer((req, res) => {
    let text = '';
    req.on('data', (d) => {
      text += d;
    });
    req.on('end', () => {
      const arrived = Date.now();
      const ts = String(req.headers['x-flowweb-timestamp'] ?? '');
      const sig = String(req.headers['x-flowweb-signature'] ?? '');
      const want = createHmac('sha256', SECRET).update(`${ts}.${text}`).digest('hex');
      const t = ts.length === 13 ? Number(ts) : Number(ts) * 1000;
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {}
      seen.push({ path: req.url, signed: sig === want, ageMs: arrived - t, tag: body?.draft?.tag });
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'synced', lead_status: 'open', signed_up: false }));
      }, ANSWER_AFTER_MS);
    });
  });
  await new Promise((ok) => server.listen(port, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${port}`, seen, close: () => server.close() };
}

function draft(n) {
  const id = `hnt_probe-fresh000000${n}`;
  return {
    flow: KEY,
    id,
    fire_id: 'fire-probe',
    hunt_id: 'hnt_probe',
    name: `Gallery ${n}`,
    source_url: 'https://gallery.example/events',
    region: 'north-county-sd',
    channel: 'frequency',
    to: `hello${n}@gallery.example`,
    send_via: 'email',
    subject: 'A local connection',
    body: 'Hi there. https://frequencylocal.com/start/host?utm_source=flowweb',
    tag: id,
    status: 'waiting_for_owner',
    created_at: new Date(Date.now() - 86_400_000).toISOString(),
  };
}

await probe(NAME, async () => {
  const home = freshHome('crm-fresh-sig');
  const freq = await slowFrequency();
  try {
    const dir = join(home, 'flows', KEY, 'drafts');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const ids = [1, 2, 3].map((n) => {
      const d = draft(n);
      writeFileSync(join(dir, `${d.id}.json`), `${JSON.stringify(d, null, 2)}\n`, { mode: 0o600 });
      return d.id;
    });
    mkdirSync(join(home, 'creds'), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, 'creds', HANDLE), SECRET, { mode: 0o600 });

    const port = await freePort();
    const env = { FW_HOME: home, FW_VENDOR: 'fake', FW_FREQUENCY_URL: freq.url, FW_OUTCOMES_PULL_EVERY_MS: '3600000' };
    const d = spawnTs(DAEMON_BIN, ['--home', home, '--port', String(port)], { env });
    kids.push(d);
    await waitFor(() => /listening on/.test(d.output()) || d.exitCode !== null, { timeoutMs: 30000, what: 'fwd to listen' });
    check(d.exitCode === null, `fwd did not start: ${d.output().trim().split('\n')[0]}`);

    const posts = () => freq.seen.filter((x) => x.path === '/api/webhooks/flowweb-crm');
    await waitFor(() => posts().length >= 3, { timeoutMs: 40000, everyMs: 250, what: 'fwd to post all three drafts on its own' });
    for (const p of posts()) {
      check(p.signed, `the post for ${p.tag} does not carry a signature that verifies`);
      check(Math.abs(p.ageMs) <= 1500, `the post for ${p.tag} arrived with a timestamp ${p.ageMs} ms old: fwd stamped it when the run began, not when it was sent`);
    }
    const read = (id) => JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8'));
    await waitFor(() => ids.every((id) => read(id).crm?.status === 'synced'), { timeoutMs: 15000, everyMs: 250, what: 'all three drafts to record crm synced' });
  } finally {
    freq.close();
    for (const k of kids) if (k.exitCode === null) await killAndWait(k, 'SIGKILL');
  }
});
