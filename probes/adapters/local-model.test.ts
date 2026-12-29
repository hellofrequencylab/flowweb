// Probe for FW-C-284 (FlowWeb can run a small job on a model on the Owner's own machine):
// `pnpm probe adapters/local-model`.
// Tier 0.
// Surface: createAdapter('local', { local: { url, model, files, schema } }) from packages/adapters/src/index.ts,
// run against a stub of POST /v1/chat/completions on 127.0.0.1. No model and no outside network.
//
// Proves:
//   1. 'local' is a registered adapter with no credential, and the router can never give it a ledger run.
//   2. One job: the named file goes in the prompt as data, the server is asked once with no tools, and the
//      answer lands in the one file the work order names. The run costs nothing and names its model.
//   3. An answer that is not a JSON object fails the run and writes nothing.
//   4. With no model or files set (a ledger run sent to it by name) it refuses before any call.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import * as adapters from '../../packages/adapters/src/index.ts';

const example = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../contracts-core/examples/19-vendor-adapter-input.json'), 'utf8'),
);

async function withStub(text: string, body: (url: string, dir: string, seen: Record<string, unknown>[]) => Promise<void>) {
  const seen: Record<string, unknown>[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ path: req.url, ...JSON.parse(raw) });
      const say = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      say({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] });
      say({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 7 } });
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const dir = mkdtempSync(join(tmpdir(), 'fw-probe-local-'));
  writeFileSync(join(dir, 'reply.json'), '{"untrusted_text":"How much is it?"}\n');
  try {
    await body(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, dir, seen);
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function input(dir: string) {
  const i = structuredClone(example);
  i.run_id = `run_p${Math.random().toString(36).slice(2, 10)}`;
  i.workspace = { path: dir, base_commit: '0'.repeat(40), read_only: false };
  i.work_order.goal = 'Pick one label: asks_price, no.';
  i.work_order.scope = { touches: ['intent.json'], forbidden: ['reply.json'] };
  i.instruction_files = [];
  i.sandbox = { isolation: 'worktree_only', network_policy: 'allowlist', egress_allowlist: [] };
  i.budget = { max_turns: 4 };
  i.caps = { max_turns: 4, max_wall_clock_s: 30 };
  return i;
}

async function run(options: Record<string, unknown>, dir: string) {
  const r = (adapters.createAdapter as (n: string, o: unknown) => adapters.VendorAdapter)('local', { local: options }).start(input(dir));
  for await (const _ of r.events) {
    // drain
  }
  return r.result;
}

test('local is a registered adapter with no credential that the router never gives a ledger run', () => {
  expect(adapters.ADAPTER_NAMES as readonly string[]).toContain('local');
  expect((adapters.ADAPTER_CREDENTIALS as Record<string, unknown>).local).toEqual([]);
  const entry = adapters.adapterRegistry().find((a) => (a.name as string) === 'local');
  expect(entry?.capabilities.supports_schema).toBe(false);
});

test('one job: asked once with the file as data and no tools, the answer is written, the cost is zero', async () => {
  await withStub('{"intent":"asks_price"}', async (url, dir, seen) => {
    const result = await run({ url, model: 'small:4b', files: ['reply.json'] }, dir);
    expect(result.status).toBe('completed');
    expect(result.adapter).toMatchObject({ vendor: 'local', model: 'small:4b' });
    expect(result.cost?.usd).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'intent.json'), 'utf8'))).toEqual({ intent: 'asks_price' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ path: '/v1/chat/completions', model: 'small:4b' });
    expect(seen[0]).not.toHaveProperty('tools');
    expect(JSON.stringify(seen[0]?.messages)).toContain('How much is it?');
  });
});

test('an answer that is not a JSON object fails the run and writes nothing', async () => {
  await withStub('They want the price.', async (url, dir) => {
    const result = await run({ url, model: 'small:4b', files: ['reply.json'] }, dir);
    expect(result.status).toBe('failed');
    expect(existsSync(join(dir, 'intent.json'))).toBe(false);
  });
});

test('with no model or files set it refuses before any call', async () => {
  await withStub('{}', async (url, dir, seen) => {
    expect((await run({ url }, dir)).status).toBe('refused');
    expect(seen).toEqual([]);
  });
});
