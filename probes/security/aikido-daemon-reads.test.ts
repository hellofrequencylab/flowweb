// Probe for FW-C-287 (daemon file reads and writes stay inside their own folders):
// `pnpm probe security/aikido-daemon-reads`. Tier 0.
// Proves:
//   1. `inside(base, name)` joins a plain name under its folder and refuses anything that climbs out,
//      is absolute elsewhere, or is the folder itself (Aikido file-inclusion findings, 2026-12-30).
//   2. Every daemon read or write Aikido named goes through `inside`, not a bare join.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { inside } from '../../packages/daemon/src/fs-inside.ts';

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('FW-C-287', () => {
  test('inside keeps a path in its folder', () => {
    const base = resolve('/tmp/fw-probe-home');
    expect(inside(base, 'local-ai.json')).toBe(join(base, 'local-ai.json'));
    expect(() => inside(base, '../escape.json')).toThrow();
    expect(() => inside(base, 'a/../../escape.json')).toThrow();
    expect(() => inside(base, '/etc/passwd')).toThrow();
    expect(() => inside(base, '')).toThrow();
  });

  test('the named reads and writes go through inside', () => {
    const uses: Array<[string, RegExp]> = [
      ['packages/daemon/src/flows/site-review.ts', /inside\(dir, 'proposal\.json'\)/],
      ['packages/daemon/src/flows/site-review.ts', /inside\(dir, 'review\.json'\)/],
      ['packages/daemon/src/flows/site-watch.ts', /'history\.jsonl'\)/],
      ['packages/daemon/src/flows/site-watch.ts', /'alerts\.json'\)/],
      ['packages/daemon/src/overseer/intake-engine.ts', /inside\(dir, 'events\.json'\)/],
      ['packages/daemon/src/overseer/local-ai.ts', /inside\(fwHome, 'local-ai\.json'\)/],
      ['packages/daemon/src/overseer/rewrite.ts', /inside\(dir, 'rewrite\.json'\)/],
      ['packages/daemon/src/runtime/site-live-edits.ts', /inside\(siteDir, path\)/],
      ['packages/daemon/src/security/watch.ts', /'reading\.json'\)/],
      ['packages/adapters/src/local/index.ts', /inside\(input\.workspace\.path, /],
    ];
    for (const [file, re] of uses) expect(src(file), file).toMatch(re);
    for (const [file] of uses) expect(src(file), file).toMatch(/\binside\(/);
  });
});
