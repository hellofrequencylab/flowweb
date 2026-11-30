// Probe for FW-C-200 (on flowweb.app a person asks for a site change in plain words and gets a preview on
// their own playground): `pnpm probe hosted/site-ask`.
// probe-timeout-s: 300
// Tier 0.
// Surfaces: hosted/supabase/migrations run in order inside PGlite under a small stand-in for Supabase's
// auth schema; hosted/server/sites.mjs and requests.mjs; and the page's box, packages/web/src/site/
// AskChange.tsx, checked in probes/hosted/site-ask.spec.tsx with vitest in jsdom against a fetch stub.
//
// The surface this probe expects:
//   The request kind site.ask, queued by fw_request for an owner, admin or helper and refused for a viewer.
//   POST /v1/sites/{site}/ask { text } maps to { kind 'site.ask', flow 'all', draft_id: site, payload: { text } }
//   and nothing else the browser sent. The relay's call is POST /projects/{site}/site/ask
//   { text, by: <sign-in email, lowercased>, role: 'helper' } with no copy_id.
//   AskChange({ site, done }) is a form named "Ask for a change" with a text box and the button
//   "Make this change on my playground". fwd's answer is { status: 'preview_ready' | 'no_change' | 'refused'
//   | 'failed', copy: { id, name, preview_url } | null, changed, skipped, reply, agent_note }.
//
// Proves, in order:
//   1. A helper, an admin and the owner can queue an ask; a viewer and a one-flow member cannot.
//   2. Only the words are kept from what the browser sends, and the relay's call names the person by their
//      sign-in email and names no playground.
//   3. The page checks pass (3 of them): waiting then the reply and preview link; a refusal shown as one;
//      nothing sent without words.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'hosted/site-ask';
const MIG = join(root, 'hosted/supabase/migrations');
const STUB = `
  create schema if not exists auth;
  create schema if not exists extensions;
  create extension if not exists pgcrypto with schema extensions;
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  end $$;
  grant usage on schema auth, extensions, public to anon, authenticated;
  create table auth.users (id uuid primary key, email text);
  create function auth.jwt() returns jsonb language sql stable as
    $f$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $f$;
  create function auth.uid() returns uuid language sql stable as
    $f$ select nullif(auth.jwt() ->> 'sub', '')::uuid $f$;
`;
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PEOPLE = Object.fromEntries(
  ['owner', 'admin', 'helper', 'viewer', 'flowhelper'].map((r, i) => [r, { id: uid(i + 1), email: `${r}@example.com` }]),
);
const SITE = 'prj_shop';

await probe(NAME, async () => {
  const page = join(root, 'packages/web/src/site/AskChange.tsx');
  if (!existsSync(page) || !/export\s+function\s+AskChange\b/.test(readFileSync(page, 'utf8')))
    missing('packages/web/src/site/AskChange.tsx does not export AskChange (row FW-C-200)');
  if (!existsSync(join(root, 'hosted/server/sites.mjs'))) missing('hosted/server/sites.mjs is not on this branch yet');
  const requests = await import(pathToFileURL(join(root, 'hosted/server/requests.mjs')).href);
  if (requests.requestOf('POST', `/sites/${SITE}/ask`, { text: 'x' })?.kind !== 'site.ask')
    missing('POST /sites/{site}/ask is not a request the server knows (row FW-C-200)');

  // 1. Who may ask.
  const req = createRequire(join(root, 'package.json'));
  const { PGlite } = await import(pathToFileURL(req.resolve('@electric-sql/pglite')).href);
  const { pgcrypto } = await import(pathToFileURL(req.resolve('@electric-sql/pglite/contrib/pgcrypto')).href);
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(STUB);
  for (const p of Object.values(PEOPLE)) await db.query('insert into auth.users (id, email) values ($1, $2)', [p.id, p.email]);
  for (const f of readdirSync(MIG).filter((f) => f.endsWith('.sql')).sort()) await db.exec(readFileSync(join(MIG, f), 'utf8'));
  const as = async (who, sql, params = []) => {
    const p = PEOPLE[who];
    const claims = { sub: p.id, email: p.email, role: 'authenticated', aal: 'aal1' };
    await db.exec('reset role');
    await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify(claims)]);
    await db.exec('set role authenticated');
    try {
      return (await db.query(sql, params)).rows;
    } finally {
      await db.exec('reset role');
    }
  };
  const codeOf = async (...args) => {
    try {
      await as(...args);
      return null;
    } catch (e) {
      return e.code ?? String(e.message);
    }
  };
  const [{ acc }] = await as('owner', `select public.fw_create_account('Corner Shop') as acc`);
  for (const r of ['admin', 'helper', 'viewer'])
    await db.query(`insert into public.fw_members (account_id, user_id, email, role) values ($1, $2, $3, $4)`, [acc, PEOPLE[r].id, PEOPLE[r].email, r]);
  await db.query(
    `insert into public.fw_members (account_id, user_id, email, role, flows) values ($1, $2, $3, 'helper', '{some-flow}')`,
    [acc, PEOPLE.flowhelper.id, PEOPLE.flowhelper.email],
  );
  const ASK = `select public.fw_request($1, 'site.ask', 'all', $2, $3::jsonb) as id`;
  const words = JSON.stringify({ text: 'Make the banner green' });
  for (const who of ['owner', 'admin', 'helper'])
    check((await codeOf(who, ASK, [acc, SITE, words])) === null, `${who} could not ask for a site change`);
  for (const who of ['viewer', 'flowhelper'])
    check((await codeOf(who, ASK, [acc, SITE, words])) === '42501', `${who} could ask for a site change`);
  const { rows } = await db.query(`select created_by, payload from public.fw_requests where kind = 'site.ask' order by created_at`);
  check(rows.length === 3, `expected 3 queued asks, found ${rows.length}`);
  check(rows.every((r) => /@example\.com$/.test(r.created_by)), 'a queued ask is not stamped with the sign-in email');

  // 2. Only the words, and the asker by their sign-in email.
  const asked = requests.requestOf('POST', `/sites/${SITE}/ask`, { text: '  Make the banner green ', copy_id: 'c900', by: 'owner@example.com', role: 'owner' });
  check(JSON.stringify(asked.payload) === JSON.stringify({ text: 'Make the banner green' }), `the request kept more than the words: ${JSON.stringify(asked.payload)}`);
  check(asked.draft_id === SITE && asked.flow === 'all', 'the request does not name the site');
  check(Boolean(requests.requestOf('POST', `/sites/${SITE}/ask`, { text: ' ' })?.error), 'an empty ask was accepted');
  check(Boolean(requests.requestOf('POST', `/sites/${SITE}/ask`, { text: 'x'.repeat(2001) })?.error), 'an ask over 2000 characters was accepted');
  const call = requests.fwdCallFor({ ...asked, created_by: 'Helper@Example.com' });
  check(call?.method === 'POST' && call.path === `/projects/${SITE}/site/ask`, `the relay's call is ${call?.method} ${call?.path}`);
  check(JSON.stringify(call.body) === JSON.stringify({ text: 'Make the banner green', by: 'helper@example.com', role: 'helper' }), `the relay's call carries ${JSON.stringify(call.body)}`);
  check(requests.fwdCallFor({ ...asked, created_by: '' }) === null, 'an ask with nobody behind it was passed on');

  // 3. The page checks.
  const mods = join(root, 'packages/web/node_modules');
  const cfg = join(tmpDir('site-ask'), 'vitest.config.mjs');
  writeFileSync(
    cfg,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: {
        environment: 'jsdom',
        environmentOptions: { jsdom: { url: 'https://flowweb.example/' } },
        include: [join(root, 'probes/hosted/site-ask.spec.tsx')],
        testTimeout: 30000,
      },
    }).replace(/}$/, '')}, resolve: { alias: [
      { find: /^react(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react`)} + '$1' },
      { find: /^react-dom(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react-dom`)} + '$1' },
      { find: '@testing-library/react', replacement: ${JSON.stringify(`${mods}/@testing-library/react`)} },
    ] } };\n`,
  );
  const v = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', '--config', cfg], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180000,
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
  });
  const out = `${v.stdout ?? ''}${v.stderr ?? ''}`;
  const failed = out.split('\n').filter((l) => /✗|×|FAIL|AssertionError|Error:/.test(l)).slice(0, 8);
  check(v.status === 0, `the ask box checks failed (exit ${v.status}):\n${failed.join('\n') || out.slice(-800)}`);
  check(/Tests\s+3 passed/.test(out), `expected 3 ask box checks to pass:\n${out.slice(-400)}`);
});
