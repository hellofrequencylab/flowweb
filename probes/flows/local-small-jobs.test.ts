// Probe for FW-C-285 (the small flow jobs can run on the Owner's local model, and fall back to the flow's
// own AI when its answer does not pass): `pnpm probe flows/local-small-jobs`.
// Tier 0.
// Surfaces: readLocalAi, writeLocalAi and localFor from packages/daemon/src/overseer/local-ai.ts, engineIntent
// from packages/daemon/src/overseer/reply-engine.ts and the meter file $FW_HOME/meter/turns.jsonl, run
// against a stub of POST /v1/chat/completions on 127.0.0.1. No model and no outside network.
//
// Proves:
//   1. With the local model set for 'reply', engineIntent answers from the stub server, the flow's own AI
//      is not started, and the meter file has a turn with vendor local at zero dollars.
//   2. A local answer that is not on the label list is thrown away: the flow's own AI (the fake here)
//      still answers, and both turns are metered.
//   3. writeLocalAi refuses an address with a user name and password, and a step that is not a small job,
//      and writes nothing.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createAdapter } from '../../packages/adapters/src/index.ts';
import { ensureFwHome, REPO_ROOT } from '../../packages/daemon/src/daemon.ts';
import { localFor, readLocalAi, writeLocalAi } from '../../packages/daemon/src/overseer/local-ai.ts';
import { engineIntent } from '../../packages/daemon/src/overseer/reply-engine.ts';
import { openStore } from '../../packages/eventlog/src/index.ts';

const FLOW = 'neighborhood-activation';
const LABELS = ['asks_price', 'interested', 'no'];

/** A fresh FW_HOME, a stub model server that answers `text`, and a count of the flow's own AI runs. */
async function withJob(
  text: string,
  body: (j: { home: string; url: string; asked: () => number; engines: string[]; intent: (reply: string) => Promise<string | null> }) => Promise<void>,
) {
  let asked = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      asked += 1;
      const say = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      say({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] });
      say({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 3 } });
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const home = mkdtempSync(join(tmpdir(), 'fw-probe-local-jobs-'));
  ensureFwHome(home);
  const store = openStore({ path: join(home, 'db', 'fw.sqlite'), lockPath: join(home, 'fwd.lock') });
  const engines: string[] = [];
  const d = {
    writer: store.writer!,
    repoRoot: REPO_ROOT,
    fwHome: home,
    env: {},
    keychain: false as const,
    // The local adapter is the real one. Whatever the flow's own AI is, the fake stands in for it.
    adapterFactory: ((name: string, options: unknown) => {
      if (name === 'local') return (createAdapter as (n: string, o: unknown) => unknown)(name, options);
      engines.push(name);
      const fake = createAdapter('fake');
      return { ...fake, start: (i: never, o: object) => fake.start(i, { ...o, scenario: 'reply_intent' }) };
    }) as never,
  };
  try {
    await body({
      home,
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      asked: () => asked,
      engines,
      intent: (reply) => engineIntent(d, FLOW, reply, LABELS),
    });
  } finally {
    store.close();
    server.closeAllConnections();
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
}

const turns = (home: string) =>
  readFileSync(join(home, 'meter', 'turns.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { step: string; vendor: string; model: string; usd: number });

test("set for reply, the local model reads a reply's intent and the turn is metered as local", async () => {
  await withJob('{"intent":"asks_price"}', async (j) => {
    expect(writeLocalAi(j.home, { url: j.url, model: 'small:4b', steps: ['reply'] }).changed).toBe(true);
    expect(localFor(j.home, 'reply')).toMatchObject({ url: j.url, model: 'small:4b' });
    expect(localFor(j.home, 'rewrite')).toBeNull();
    expect(await j.intent('How much is it?')).toBe('asks_price');
    expect(j.asked()).toBe(1);
    expect(j.engines).toEqual([]);
    expect(turns(j.home)).toMatchObject([{ step: 'reply', vendor: 'local', model: 'small:4b', usd: 0 }]);
  });
});

test("a local answer that is not on the list falls back, and the flow's own AI still answers", async () => {
  await withJob('{"intent":"buy_crypto"}', async (j) => {
    writeLocalAi(j.home, { url: j.url, model: 'small:4b', steps: ['reply'] });
    // The fake reads any reply without "ignore" in it as interested.
    expect(await j.intent('Sounds good to me.')).toBe('interested');
    expect(j.asked()).toBe(1);
    expect(j.engines).toHaveLength(1);
    const t = turns(j.home);
    expect(t).toHaveLength(2);
    expect(t[0]).toMatchObject({ step: 'reply', vendor: 'local', model: 'small:4b', usd: 0 });
    expect(t[1]?.model).not.toBe('small:4b');
  });
});

test('an address with a password, or a step that is not a small job, is refused and nothing is written', async () => {
  await withJob('{}', async (j) => {
    const good = { url: j.url, model: 'small:4b', steps: ['reply'] };
    expect(() => writeLocalAi(j.home, { ...good, url: 'http://owner:pw@127.0.0.1:11434/v1' })).toThrow();
    expect(() => writeLocalAi(j.home, { ...good, steps: ['cycle'] })).toThrow();
    expect(existsSync(join(j.home, 'local-ai.json'))).toBe(false);
    expect(readLocalAi(j.home)).toBeNull();
  });
});
