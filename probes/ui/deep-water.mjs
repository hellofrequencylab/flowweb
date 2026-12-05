// Owner-selected Deep water visual acceptance. Historical Signal/radius probes stay unchanged.
// probe-timeout-s: 60
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, probe, root } from '../c0/_lib.mjs';

await probe('ui/deep-water', async () => {
  const kit = join(root, 'packages/web/src/ui-kit');
  const tokens = readFileSync(join(kit, 'tokens.css'), 'utf8');
  for (const [role, face] of Object.entries({
    display: 'Urbanist', sans: 'Instrument Sans', script: 'Playwrite NZ', mono: 'Geist Mono',
  })) {
    check(new RegExp(`--font-${role}:\\s*"${face}"`).test(tokens), `${role} must use ${face}`);
    check(tokens.includes(`font-family: "${face}"`), `local font declaration missing for ${face}`);
  }
  for (const file of tokens.matchAll(/url\("\.\/fonts\/([^"\)]+)"\)/g)) {
    check(existsSync(join(kit, 'fonts', file[1])), `local font missing: ${file[1]}`);
  }
  check(/--surface-page:\s*#0b1520/i.test(tokens), 'dark theme needs the reference navy page');
  check(/--surface-page:\s*#f3f1ec/i.test(tokens), 'light theme needs warm paper');
  check(/--radius-lg:\s*26px/.test(tokens), 'cards need the reference radius');
  check(/--radius-flow:\s*32px/.test(tokens), 'flow surfaces need the reference radius');
  const base = readFileSync(join(kit, 'base.css'), 'utf8');
  check(/prefers-reduced-motion:\s*reduce[\s\S]*?animation:\s*none\s*!important/.test(base), 'reduced motion must stop animation');
  check(/data-calm="on"\][\s\S]*?animation:\s*none\s*!important/.test(base), 'calm mode must stop animation');
});
