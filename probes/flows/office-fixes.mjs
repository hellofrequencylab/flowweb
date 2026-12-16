// Probe for FW-C-248 (two things that stopped working for the Office's usability seat and for do-not-contact):
// `pnpm probe flows/office-fixes`.
// probe-timeout-s: 60
// Tier 0.
// Surfaces: hosted/server/requests.mjs (pure) and packages/daemon/src/flows/site-improvement.ts (pure).
//
// Proves, in order:
//   1. A do-not-contact sent from flowweb.app for a copy of a flow (base--slug) is relayed to the base flow's
//      route, whose list every copy reads; before, fwd answered "no route" and the copy's block failed.
//   2. The site-improvement error read asks Vercel for at most 23 hours of logs, the window the Pro plan keeps;
//      before, it asked for 24 and every read failed.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, missing, probe, root } from '../c0/_lib.mjs';

const NAME = 'flows/office-fixes';
const imp = (p) => import(pathToFileURL(join(root, p)).href);

await probe(NAME, async () => {
  const { requestOf, fwdCallFor } = await imp('hosted/server/requests.mjs');
  const body = { email: '@example.org', reason: 'They said no' };
  const call = fwdCallFor(requestOf('POST', '/flows/neighborhood-activation--studios/do-not-contact', body));
  check(
    call?.path === '/flows/neighborhood-activation/do-not-contact',
    `a copy's do-not-contact goes to ${call?.path}, want the base flow's /flows/neighborhood-activation/do-not-contact`,
  );
  check(JSON.stringify(call?.body) === JSON.stringify(body), 'the block lost its body on the way');

  const src = 'packages/daemon/src/flows/site-improvement.ts';
  if (!existsSync(join(root, src))) missing(`${src} does not exist`);
  const si = await imp(src);
  if (typeof si.logWindow !== 'function') missing('site-improvement.ts has no logWindow (row FW-C-248)');
  for (const [given, want] of [['24h', '23h'], ['2d', '23h'], ['bad', '23h'], ['6h', '6h']])
    check(si.logWindow(given) === want, `logWindow(${given}) is ${si.logWindow(given)}, want ${want}`);
});
