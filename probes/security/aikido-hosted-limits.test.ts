// Probe for FW-C-257 (the hosted site's Aikido findings stay fixed): `pnpm probe security/aikido-hosted-limits`.
// Tier 0.
// Surfaces: hosted/server/assistant.mjs and packages/web/src/setup/assistant.ts (looksLikeSecret),
// hosted/server/writing-coach.mjs (runWritingCoach, through writing-coach-model.mjs), hosted/server/console.mjs (answerConsole),
// hosted/server/ai-quota.mjs (takeAiSlot) and api/v1.mjs, api/plugin.mjs (POST /links/{id}/events).
// Proves, in order:
//   1. A URL carrying a user name and password, a URL carrying a token in its query, and an AWS key are
//      refused as secrets on both sides; an ordinary link and question are not (1579651769).
//   2. A section id holding a key stops model-assisted coaching before the provider is called (1579651703).
//   3. What Kevin is sent from the mirror carries no email address or phone number (1579651719).
//   4. One person gets 6 model calls a minute and the 7th is refused, and api/v1.mjs takes a slot before
//      each of the setup assistant, Kevin and the first run (1579651690).
//   5. A funnel event over the size limit is refused without its body being read past the limit, and an
//      event carrying a field the documented list does not name never reaches the database (1579651775,
//      1579651710).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, test } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
const load = (p: string) => import(pathToFileURL(join(root, p)).href);
// Fake key shapes, assembled at run time so the repository's secret scan never sees a key-shaped literal.
const fake = (...parts: string[]) => parts.join('');
const AWS_LONG = fake('AK', 'IA', 'ABCDEFGHIJKLMNOP');
const AWS_TEMP = fake('AS', 'IA', 'ABCDEFGHIJKLMNOP');
const ANTHROPIC = fake('sk-', 'ant-', 'api03-', 'abcdefghijklmnopqrstuvwxyz');
const SITE_KEY = fake('probe', '-site-', 'key');

describe('FW-C-257 hosted site limits', () => {
  test('1. credential-shaped URLs and AWS keys are secrets on both sides', async () => {
    const server = await load('hosted/server/assistant.mjs');
    const page = await load('packages/web/src/setup/assistant.ts');
    for (const looks of [server.looksLikeSecret, page.looksLikeSecret]) {
      expect(looks(`use https://bob:${fake('hunter', '22')}@db.example.com/app`)).toBe(true);
      expect(looks(`it said https://x.io/cb?${fake('access_', 'token')}=${fake('abcd1234', 'efgh')}`)).toBe(true);
      expect(looks(AWS_TEMP)).toBe(true);
      expect(looks(AWS_LONG)).toBe(true);
      expect(looks('open https://flowweb.app/settings?tab=ai')).toBe(false);
      expect(looks('Which AI should I use?')).toBe(false);
    }
  });

  test('2. a key in a section id never reaches the provider', async () => {
    const { runWritingCoach } = await load('hosted/server/writing-coach.mjs');
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      throw new Error('the provider must not be called');
    };
    const project = {
      id: 'p1',
      title: 'Essay',
      revision: 1,
      content: {
        format: 'essay',
        source: 'blank',
        brief: {},
        sections: [
          { id: ANTHROPIC, title: 'One', purpose: '', text: 'Some words here.' },
        ],
      },
    };
    const env = { FW_WRITERS_BLOCK_MODEL_ENABLED: 'true', FW_ASSISTANT_ANTHROPIC_KEY: SITE_KEY };
    await runWritingCoach(project, { useModel: true }, { env, fetchImpl });
    expect(calls).toBe(0);
    // The control: the same request with a plain id does reach the provider.
    const plain = { ...project, content: { ...project.content, sections: [{ ...project.content.sections[0], id: 'one' }] } };
    await runWritingCoach(plain, { useModel: true }, { env, fetchImpl });
    expect(calls).toBe(1);
  });

  test('3. Kevin is not sent the email addresses or phone numbers in the mirror', async () => {
    const { answerConsole } = await load('hosted/server/console.mjs');
    let sent = '';
    const fetchImpl = async (_url: string, init: { body: string }) => {
      sent += init.body;
      return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Fine.' }] }), {
        status: 200,
      });
    };
    const read = async () => ({
      data: { flows: [{ key: 'main', lead: { email: 'jane.doe@example.com', phone: '+1 (619) 555-0100' } }] },
    });
    await answerConsole(
      { question: 'How are my flows doing?', page: { name: 'Today', path: '/today' } },
      { env: { FW_ASSISTANT_ANTHROPIC_KEY: SITE_KEY }, fetchImpl, role: 'owner', read },
    );
    expect(sent.length).toBeGreaterThan(0);
    expect(sent).not.toContain('jane.doe@example.com');
    expect(sent).not.toContain('555-0100');
  });

  test('4. model calls are metered per person, and every site assistant takes a slot', async () => {
    const { takeAiSlot, AI_LIMITS } = await load('hosted/server/ai-quota.mjs');
    const t = Date.parse('2026-12-28T10:00:00Z');
    for (let i = 0; i < AI_LIMITS.perMinute; i += 1) expect(takeAiSlot('probe-user', t)).toBe(true);
    expect(takeAiSlot('probe-user', t)).toBe(false);
    expect(takeAiSlot('someone-else', t)).toBe(true);
    const v1 = readFileSync(join(root, 'api/v1.mjs'), 'utf8');
    for (const route of ['/assistant/setup', '/assistant/console', '/assistant/start']) {
      const at = v1.indexOf(`path === '${route}'`);
      expect(at, `${route} is routed`).toBeGreaterThan(-1);
      expect(v1.slice(at, at + 200), `${route} takes a slot first`).toMatch(/takeAiSlot\(/);
    }
  });

  test('5. funnel events are bounded and carry only documented fields', async () => {
    process.env.SUPABASE_URL = 'https://probe.invalid';
    process.env.SUPABASE_ANON_KEY = 'anon';
    const { POST } = await load('api/plugin.mjs');
    const link = '11111111-2222-4333-8444-555555555555';
    const url = `https://flowweb.app/api/v1/plugin?__p=links/${link}/events`;
    const { HEADERS } = await load('hosted/server/frequency-link.mjs');
    const h = { [HEADERS.link]: link, [HEADERS.timestamp]: '1', [HEADERS.signature]: 'sig' };
    let reached = 0;
    const real = globalThis.fetch;
    globalThis.fetch = (async () => {
      reached += 1;
      return new Response('"id"', { status: 200 });
    }) as typeof fetch;
    try {
      let pulled = 0;
      const huge = new ReadableStream({
        pull(c) {
          pulled += 1;
          if (pulled > 64) return c.close();
          c.enqueue(new Uint8Array(4096));
        },
      });
      const big = await POST(
        new Request(url, { method: 'POST', headers: h, body: huge, duplex: 'half' } as RequestInit),
      );
      expect(big.status).toBe(413);
      expect(pulled).toBeLessThan(64);
      const event = { type: 'event.second', at: '2026-12-28T10:00:00Z', space_id: 'space-1', note: 'not listed' };
      const extra = await POST(new Request(url, { method: 'POST', headers: h, body: JSON.stringify(event) }));
      expect(extra.status).toBe(400);
      expect(reached).toBe(0);
      const { note: _n, ...plain } = event;
      const okay = await POST(new Request(url, { method: 'POST', headers: h, body: JSON.stringify(plain) }));
      expect(okay.status).toBe(202);
      expect(reached).toBe(1);
    } finally {
      globalThis.fetch = real;
    }
  });
});
