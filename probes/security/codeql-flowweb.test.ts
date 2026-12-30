// Probe for FW-C-283 (flowweb's first code scanning pass: the real findings fixed):
// `pnpm probe security/codeql-flowweb`. Tier 0.
// Proves:
//   1. Redaction of private keys gives the same result as the old pattern and stays fast on text full of
//      "BEGIN " (CodeQL js/polynomial-redos #17, #18).
//   2. A pasted relay result finds the same fenced JSON as before and stays fast on a fence followed by many
//      blank lines (#15).
//   3. The live-edits catcher refuses a record branch or remote that git would read as an option before it
//      runs git (#3, #4); the site mirror clone ends git's options before the URL (#2).
//   4. Pairing codes draw each character evenly (#1), and slug and folder trims use no slow pattern (#16, #19).
//   5. The hosted /v1 mirror read keeps the error's own text out of the response (#12).
//   6. An invite link, /join/<token>, reaches the visit counts as /join/ only (Aikido on #529).
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { visitUrl } from '../../packages/web/src/hosted/visits.ts';
import { extractJson } from '../../packages/daemon/src/relay/src/relay.ts';
import { catchLiveEdits } from '../../packages/daemon/src/runtime/site-live-edits.ts';
import { REDACTED, redactSecrets } from '../../packages/eventlog/src/redact.ts';

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const OLD_PEM = /(?:-----)?BEGIN [\s\S]*?PRIVATE KEY(?:[\s\S]*?-----END [^-]*PRIVATE KEY-----|[\s\S]*$)/g;
const redact = (s: string) => (redactSecrets({ s }).value as { s: string }).s;

describe('FW-C-283', () => {
  test('private keys are redacted as before, quickly', () => {
    // Built from parts so the secret scanner does not read a sample as a real key.
    const PK = ['PRIVATE', 'KEY'].join(' ');
    const D = '-'.repeat(5);
    const samples = [
      `a ${D}BEGIN RSA ${PK}${D}\nbody\n${D}END RSA ${PK}${D} b`,
      `x BEGIN ${PK} abc`,
      `${D}BEGIN ${PK}${D}\nk\n${D}END ${PK}${D}\nmid\nBEGIN EC ${PK} rest`,
      'BEGIN nothing here',
      `BEGIN BEGIN ${PK} ${D}END X${D}END Y ${PK}${D} tail`,
    ];
    for (const s of samples) expect(redact(s)).toBe(s.replace(OLD_PEM, REDACTED));
    const crafted = 'BEGIN '.repeat(200_000);
    const t = Date.now();
    redact(`${crafted}x`);
    redact(`BEGIN ${PK}${`${D}END `.repeat(100_000)}`);
    expect(Date.now() - t).toBeLessThan(1500);
  });

  test('a pasted result finds the same fenced JSON, quickly', () => {
    expect(extractJson('here\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('```\n\n{"b":2}```')).toEqual({ b: 2 });
    expect(extractJson('```json {"c":3}``` and {"d":4}')).toEqual({ c: 3 });
    const t = Date.now();
    expect(() => extractJson(`\`\`\`${'\n'.repeat(200_000)}`)).toThrow();
    expect(Date.now() - t).toBeLessThan(1500);
  });

  test('git never gets an option where a branch, remote or URL belongs', async () => {
    const host = {
      getHeadSha: async () => {
        throw new Error('git host reached');
      },
    } as unknown as Parameters<typeof catchLiveEdits>[0]['host'];
    const base = { live: new Map(), siteName: 'Shop', repoDir: '/nonexistent', host };
    await expect(catchLiveEdits({ ...base, base: '--upload-pack=touch /tmp/x' })).rejects.toThrow(/unsafe record branch/);
    await expect(catchLiveEdits({ ...base, base: 'main', remote: '-oProxyCommand=x' })).rejects.toThrow(/unsafe git remote/);
    expect(src('packages/daemon/src/flows/site-diagnose.ts')).toMatch(/'main',\s*'--',\s*url,\s*dir/);
  });

  test('even pairing codes and no slow trims', () => {
    const auth = src('packages/daemon/src/auth.ts');
    expect(auth).toMatch(/randomInt\(CODE_ALPHABET\.length\)/);
    expect(auth).not.toMatch(/% CODE_ALPHABET\.length/);
    expect(src('packages/ledger/src/home.ts')).not.toMatch(/\^-\+\|-\+\$/);
    expect(src('packages/daemon/src/runtime/site-live-edits.ts')).not.toMatch(/\^\\\/\+\|\\\/\+\$/);
  });

  test('the hosted mirror read does not echo the error text', () => {
    expect(src('api/v1.mjs')).not.toMatch(/err\(502, 'internal', String\(e/);
  });

  test('an invite token never reaches the visit counts', () => {
    expect(visitUrl('https://flowweb.app/join/abc123secret?x=1')).toBe('https://flowweb.app/join/');
    expect(visitUrl('/join/abc123secret#x')).toBe('/join/');
    expect(visitUrl('https://flowweb.app/flows')).toBe('https://flowweb.app/flows');
  });
});
