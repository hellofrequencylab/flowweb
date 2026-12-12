// Probe for FW-C-244 (a flowweb.app login stays signed in): `pnpm probe ui/stay-signed-in`.
// probe-timeout-s: 180
// Tier 0.
// Surfaces: packages/web/src/hosted/auth.ts and packages/web/src/api/client.ts (checks in
// probes/ui/stay-signed-in.spec.ts, vitest in jsdom with Supabase Auth and the hosted /v1 stubbed), and
// api/v1.mjs (checked below with Supabase stubbed).
//
// The surface this probe expects:
//   hosted/auth.ts  accessToken()                       renews a few minutes early; a Supabase 5xx, rate limit or no
//                                                       network keeps the login; only a gone refresh token signs out
//                                                       renews from the newest tokens another tab saved, never
//                                                       spending a refresh token another tab already used
//                   renewAfterRejection(token) -> { kind: 'renewed', token } | { kind: 'signed_out' } | { kind: 'offline' }
//   api/client.ts   a 401 from /v1 renews once and retries; a renewal that cannot reach Supabase throws
//                   UnreachableError and does not show the sign-in screen
//   api/v1.mjs      a Supabase hiccup while checking the token answers 503, not 401
//
// Proves: the component checks pass (8 of them) and the server answers 503 on a hiccup and 401 on a bad token.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/stay-signed-in';

await probe(NAME, async () => {
  const src = readFileSync(join(root, 'packages/web/src/hosted/auth.ts'), 'utf8');
  if (!/export\s+(async\s+)?function\s+renewAfterRejection\b/.test(src))
    missing('packages/web/src/hosted/auth.ts does not export renewAfterRejection (row FW-C-244)');

  // The hosted /v1: a Supabase hiccup is "try again" (503), a token Supabase turns down is 401.
  process.env.SUPABASE_URL = 'https://supa.example';
  process.env.SUPABASE_ANON_KEY = 'anon-key-for-tests';
  const real = globalThis.fetch;
  let userAnswer = 500;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === '/auth/v1/user')
      return new Response(JSON.stringify(userAnswer === 200 ? { email: 'x@example.com' } : { msg: 'no' }), {
        status: userAnswer,
      });
    return new Response('[]', { status: 200 });
  };
  try {
    const { GET } = await import(`${pathToFileURL(join(root, 'api/v1.mjs')).href}?probe=${Date.now()}`);
    const ask = () =>
      GET(new Request('https://flowweb.example/api/v1?__p=session', { headers: { authorization: 'Bearer t' } }));
    const hiccup = await ask();
    check(hiccup.status === 503, `a Supabase 500 while checking the token answered ${hiccup.status}, not 503`);
    userAnswer = 429;
    const slow = await ask();
    check(slow.status === 503, `a Supabase rate limit while checking the token answered ${slow.status}, not 503`);
    userAnswer = 403;
    const bad = await ask();
    check(bad.status === 401, `a token Supabase turned down answered ${bad.status}, not 401`);
  } finally {
    globalThis.fetch = real;
  }

  const cfg = join(tmpDir('stay-signed-in'), 'vitest.config.mjs');
  writeFileSync(
    cfg,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      test: {
        environment: 'jsdom',
        environmentOptions: { jsdom: { url: 'https://flowweb.example/' } },
        include: [join(root, 'probes/ui/stay-signed-in.spec.ts')],
        testTimeout: 30000,
      },
    })};\n`,
  );
  const r = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', '--config', cfg], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
  });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const failed = out.split('\n').filter((l) => /✗|×|FAIL|AssertionError|Error:/.test(l)).slice(0, 8);
  check(r.status === 0, `the stay-signed-in checks failed (exit ${r.status}):\n${failed.join('\n') || out.slice(-800)}`);
  check(/Tests\s+8 passed/.test(out), `expected 8 stay-signed-in checks to pass:\n${out.slice(-400)}`);
});
