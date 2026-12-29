// Probe for FW-C-271 (the office the console's CEO reads is filtered like the rest of the mirror, Aikido
// 1579651719 retest): `pnpm probe security/aikido-console-office`. Tier 0.
// Surface: hosted/server/console.mjs (answerConsole with an office in view).
// Proves: what the model is sent about the office, and the text of the page in view, carries no email
// address, phone number or key, the same as the flow context already did.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, test } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
const load = (p: string) => import(pathToFileURL(join(root, p)).href);
const KEY = ['sk', 'ant', 'api03', 'Q'.repeat(40)].join('-');
const SITE_KEY = ['sk', 'ant', 'api03', 'S'.repeat(40)].join('-');

describe('the office and the page reach the model filtered (FW-C-271)', () => {
  test('no email, phone or key from the office or the page is sent', async () => {
    const { answerConsole } = await load('hosted/server/console.mjs');
    let sent = '';
    const fetchImpl = async (_url: string, init: { body: string }) => {
      sent += init.body;
      return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Fine.' }] }), {
        status: 200,
      });
    };
    const seat = (id: string, name: string) => ({ id, name, title: id.toUpperCase(), enabled: true });
    const office = {
      data: {
        pool: [],
        buildings: [
          {
            team: 'main',
            label: 'Acme',
            ceo: seat('ceo', 'Kevin'),
            departments: [
              {
                label: 'Sales',
                hired: true,
                members: [seat('cro', 'Pat')],
                items: [
                  {
                    kind: 'task',
                    id: 't1',
                    name: `Call jane.doe@example.com on +1 (619) 555-0100 with key ${KEY}`,
                    status: 'open',
                  },
                ],
              },
            ],
          },
        ],
      },
    };
    const read = async (path: string) => (path === '/office' ? office : { data: {} });
    await answerConsole(
      {
        question: 'What should the office do this week?',
        office: 'main',
        page: { name: 'Office', path: '/office', text: 'Reach sam@example.org or 858-555-0199' },
      },
      { env: { FW_ASSISTANT_ANTHROPIC_KEY: SITE_KEY }, fetchImpl, role: 'owner', read },
    );
    expect(sent, 'the office reached the model').toContain('Sales');
    for (const leak of ['jane.doe@example.com', '555-0100', KEY, 'sam@example.org', '555-0199'])
      expect(sent, `${leak.slice(0, 12)} reached the model`).not.toContain(leak);
  });
});
