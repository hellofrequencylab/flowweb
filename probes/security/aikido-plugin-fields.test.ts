// Probe for FW-C-270 (Frequency funnel events say exactly what was checked, Aikido 1579651710 retest):
// `pnpm probe security/aikido-plugin-fields`. Tier 0.
// Surface: api/plugin.mjs (POST /links/{id}/events). The raw body goes to the database, because the
// signature covers its bytes, so it must hold nothing that was not checked.
// Proves:
//   1. A field named like an inherited property (__proto__, constructor, toString) is refused.
//   2. A documented field holding an object or a list is refused.
//   3. Control: a plain documented event still reaches the database.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, test } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
const load = (p: string) => import(pathToFileURL(join(root, p)).href);

describe('funnel events carry only plain documented fields (FW-C-270)', () => {
  test('inherited names and nested values are refused; a plain event is stored', async () => {
    process.env.SUPABASE_URL = 'https://probe.invalid';
    process.env.SUPABASE_ANON_KEY = 'anon';
    const { POST } = await load('api/plugin.mjs');
    const { HEADERS } = await load('hosted/server/frequency-link.mjs');
    const link = '11111111-2222-4333-8444-555555555555';
    const url = `https://flowweb.app/api/v1/plugin?__p=links/${link}/events`;
    const h = { [HEADERS.link]: link, [HEADERS.timestamp]: '1', [HEADERS.signature]: 'sig' };
    let reached = 0;
    const real = globalThis.fetch;
    globalThis.fetch = (async () => {
      reached += 1;
      return new Response('"id"', { status: 200 });
    }) as typeof fetch;
    const send = (raw: string) => POST(new Request(url, { method: 'POST', headers: h, body: raw }));
    const base = '"type":"event.filled","at":"2026-12-28T10:00:00Z","space_id":"space-1"';
    try {
      for (const k of ['__proto__', 'constructor', 'toString']) {
        const r = await send(`{${base},"${k}":{"injected":true}}`);
        expect(r.status, `${k} was let through`).toBe(400);
      }
      for (const v of ['{"a":1}', '["a"]']) {
        const r = await send(`{${base},"event_title":${v}}`);
        expect(r.status, `a nested event_title ${v} was let through`).toBe(400);
      }
      expect(reached, 'a refused event reached the database').toBe(0);
      const ok = await send(`{${base},"event_title":"Full moon circle"}`);
      expect(ok.status).toBe(202);
      expect(reached).toBe(1);
    } finally {
      globalThis.fetch = real;
    }
  });
});
