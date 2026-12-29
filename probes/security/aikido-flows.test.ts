// Probe for FW-C-261 (the flows' outreach screens from the Aikido audit, 2026-12-28):
// `pnpm probe security/aikido-flows`. Tier 0.
// Proves:
//   1. A calendar host whose name answers a public address when checked and a private one when
//      connected (DNS rebinding) is refused, because the connection uses the address that was checked
//      (Aikido 1579651728).
//   2. A hunt lead whose country is a full name ("Germany", "Ontario") is screened as restricted, as a
//      two-letter code always was (1579651768).
//   3. The email sender skips a person on the shared do-not-contact list, or on a copy's base flow's
//      list, not only on the sending flow's own (1579651760).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';

const answers: string[][] = [];
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async () => (answers.shift() ?? ['127.0.0.1']).map((address) => ({ address, family: 4 }))),
}));

const { fetchCalendar } = await import('../../packages/daemon/src/flows/event-intake.ts');
const { parseLeads, restrictedLead } = await import('../../packages/daemon/src/flows/hunts.ts');

const root = join(import.meta.dirname, '..', '..');
const tmp = (p: string) => realpathSync(mkdtempSync(join(tmpdir(), p)));

describe('the outreach screens hold (FW-C-261)', () => {
  test('1. a name that rebinds to a private address between check and connect is refused', async () => {
    let hits = 0;
    const server = createServer((_q, r) => {
      hits++;
      r.writeHead(200, { 'content-type': 'text/calendar' }).end('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n');
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const port = (server.address() as { port: number }).port;
    try {
      // The check sees a public address; the connection would see loopback.
      answers.push(['93.184.216.34'], ['127.0.0.1']);
      await expect(
        fetchCalendar(`http://rebind.example:${port}/cal.ics`, new Date(), fetch, { allowLoopback: false }),
      ).rejects.toThrow(/loopback address/);
      expect(hits).toBe(0);
    } finally {
      server.close();
    }
  });

  test('2. a country named in full is restricted like its code', () => {
    const lead = (country: string) =>
      parseLeads({
        leads: [
          {
            hunt_id: 'h',
            event: { title: 'A night', url: 'https://events.example.com/a', country },
            organizer: { email: 'host@example.com', country },
          },
        ],
      })[0]!;
    for (const c of ['Germany', 'United Kingdom', 'Ontario', 'Deutschland', 'DE']) expect(restrictedLead(lead(c))).toBe(true);
    // Control: a place that is not restricted stays open.
    expect(restrictedLead(lead('Mexico'))).toBe(false);
  });

  test('3. the sender honours the shared and the base flow do-not-contact lists', async () => {
    const home = tmp('fw-sender-dnc-');
    const src = 'https://example.com/calendar';
    const opt = `I found your address on ${src}. Not interested? Reply "no" and I won't write again.`;
    const put = (flow: string, id: string, to: string) => {
      const box = join(home, 'outbox', flow);
      mkdirSync(box, { recursive: true });
      writeFileSync(
        join(box, `${id}.json`),
        JSON.stringify({ flow, id, channel: 'frequency', body: `Hi.\n\n${opt}`, lead: { to, source_url: src, subject: 'Hi' } }),
      );
      return box;
    };
    const dnc = (flow: string, list: string[]) => {
      mkdirSync(join(home, 'flows', flow), { recursive: true });
      writeFileSync(join(home, 'flows', flow, 'state.json'), JSON.stringify({ do_not_contact: list }));
    };
    dnc('neighborhood-activation', ['shared@example.com']);
    dnc('paid-ads', ['base@example.com']);
    const a = put('local-pulse', 'a-shared', 'shared@example.com');
    const b = put('paid-ads--spring', 'b-base', 'base@example.com');
    mkdirSync(join(home, 'senders'), { recursive: true });
    writeFileSync(
      join(home, 'senders', 'email.json'),
      JSON.stringify({
        mailboxes: { personal: { address: 'owner@example.com', name: 'Owner' } },
        routes: { frequency: 'personal' },
        postal: '1 Probe Street, Testville, CA 90000',
        daily_cap: 40,
        per_pass: 20,
        hours: { start: 0, end: 24, days: [0, 1, 2, 3, 4, 5, 6] },
        smtp_url: 'smtp://127.0.0.1:9',
      }),
    );
    await new Promise<void>((ok) => {
      const c = spawn(process.execPath, [join(root, 'senders', 'email.mjs'), '--once'], {
        env: { PATH: process.env.PATH, HOME: home, FW_HOME: home, FW_EMAIL_PASSWORD_PERSONAL: 'x' },
        stdio: 'ignore',
      });
      const t = setTimeout(() => c.kill('SIGKILL'), 20000);
      c.on('close', () => {
        clearTimeout(t);
        ok();
      });
    });
    expect(existsSync(join(a, 'skipped', 'a-shared.json'))).toBe(true);
    expect(existsSync(join(b, 'skipped', 'b-base.json'))).toBe(true);
  });
});
