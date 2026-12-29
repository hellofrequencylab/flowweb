// Probe for FW-C-274 (the CEO's name from the office mirror is filtered before it is written into the
// office prompt, Aikido 1579651719 second retest): `pnpm probe security/aikido-console-ceo`. Tier 0.
// Surface: hosted/server/console.mjs (answerConsole with an office in view; officePrompt).
// Proves: a CEO name carrying an email address, a phone number or a key reaches the model with none of
// them, and a plain name still reaches it unchanged.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, test } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
const load = (p: string) => import(pathToFileURL(join(root, p)).href);
const KEY = ['sk', 'ant', 'api03', 'C'.repeat(40)].join('-');
const SITE_KEY = ['sk', 'ant', 'api03', 'S'.repeat(40)].join('-');

async function sentFor(ceoName: string): Promise<string> {
  const { answerConsole } = await load('hosted/server/console.mjs');
  let sent = '';
  const fetchImpl = async (_url: string, init: { body: string }) => {
    sent += init.body;
    return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Fine.' }] }), {
      status: 200,
    });
  };
  const office = {
    data: {
      pool: [],
      buildings: [{ team: 'main', label: 'Acme', ceo: { id: 'ceo', name: ceoName, title: 'CEO', enabled: true }, departments: [] }],
    },
  };
  const read = async (path: string) => (path === '/office' ? office : { data: {} });
  await answerConsole(
    { question: 'What should the office do this week?', office: 'main', page: { name: 'Office', path: '/office', text: '' } },
    { env: { FW_ASSISTANT_ANTHROPIC_KEY: SITE_KEY }, fetchImpl, role: 'owner', read },
  );
  return sent;
}

describe("the CEO's name reaches the model filtered (FW-C-274)", () => {
  test('no email, phone or key inside the CEO name is sent', async () => {
    const sent = await sentFor(`Kevin jane.doe@example.com +1 (619) 555-0100 ${KEY}`);
    expect(sent, 'the CEO name reached the model').toContain('Kevin');
    for (const leak of ['jane.doe@example.com', '555-0100', KEY])
      expect(sent, `${leak.slice(0, 12)} reached the model`).not.toContain(leak);
  });

  test('a plain CEO name is kept', async () => {
    expect(await sentFor('Morgan Lee')).toContain('You are Morgan Lee now');
  });
});
