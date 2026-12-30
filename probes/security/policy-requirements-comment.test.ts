// Probe for FW-C-290 (the diff policy reads a requirements file's comments in one pass):
// `pnpm probe security/policy-requirements-comment`. Tier 0.
// Proves:
//   1. dependencyNames gives the same names for a requirements file as the old comment pattern did,
//      including lines that hold a carriage return or another line break character.
//   2. A line of 200,000 "#" followed by a carriage return is read quickly. The old pattern took seconds
//      on 60,000 (CodeQL js/polynomial-redos #20), inside the gate that checks a change for new dependencies.
//   3. The slow pattern is gone from the source.
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { dependencyNames } from '../../packages/policy/src/diff-rules.ts';

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

/** dependencyNames for a requirements file as it was before this row, comment pattern included. */
function oldNames(text: string): string[] {
  const names = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line || line.startsWith('-')) continue;
    const name = line.split(/[\s<>=!~;[@]/)[0];
    if (name) names.add(name.toLowerCase().replace(/[-_.]+/g, '-'));
  }
  return [...names];
}
const now = (text: string) => [...dependencyNames(text, 'requirements_txt')];

describe('FW-C-290', () => {
  test('a requirements file gives the same names as before', () => {
    const samples = [
      'Requests>=2\n# c\nflask_cors==1 ; python_version>"3"\n-r more.txt\n',
      'a==1 # one\nb # two # three\n#only\n\n  c.d_e  #x',
      'a==1 # one\r\nb==2\r\n# c\r\nd\r\n',
      'a#b\rc#d\ne\u2028#f\ng#h\u2029i\n#\r\n##\n',
      'pkg[extra]==1#x\nurl @ https://example.invalid/x#egg=y\n',
    ];
    for (const s of samples) expect(now(s)).toEqual(oldNames(s));
    // Random lines over the characters that matter, with a fixed seed.
    const alphabet = ['#', '\r', '\n', '\u2028', '\u2029', ' ', 'a', 'B', '-', '_', '.', '=', '@'];
    let seed = 289;
    const next = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    for (let i = 0; i < 20_000; i++) {
      let s = '';
      const n = next() % 24;
      for (let j = 0; j < n; j++) s += alphabet[next() % alphabet.length];
      expect(now(s)).toEqual(oldNames(s));
    }
  });

  test('a long run of "#" before a carriage return is read quickly', () => {
    const t = Date.now();
    // No cut in either line, before or now: a line break character comes after every "#".
    expect(now(`${'#'.repeat(200_000)}\r\nreal==1\n`)).toEqual(['#'.repeat(200_000), 'real']);
    expect(now(`x${'#'.repeat(200_000)}\u2028`)).toEqual([`x${'#'.repeat(200_000)}`]);
    expect(Date.now() - t).toBeLessThan(1500);
  });

  test('the slow comment pattern is gone', () => {
    expect(src('packages/policy/src/diff-rules.ts')).not.toContain('/#.*$/');
  });
});
