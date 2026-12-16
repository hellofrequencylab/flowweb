// Probe for FW-C-245 (a business on flowweb.app can be limited to the site workspace, and the limit is kept
// by the database and the hosted /v1, not by hiding screens): `pnpm probe hosted/site-only`.
// probe-timeout-s: 300
// Tier 0.
// Surfaces: hosted/supabase/migrations/0001..0018 run in order inside PGlite under a small stand-in for
// Supabase's auth schema; hosted/server/features.mjs; and api/v1.mjs against a fetch stub.
//
// The surface this probe expects:
//   Migration 0018 adds fw_accounts.features ('full' by default, or 'site'), puts the feature set into
//   fw_can, the mirror read rule, fw_link_admin and fw_set_account_app, returns features from
//   fw_my_accounts, and adds fw_set_account_features(account, 'full' | 'site') for fw_owners emails only.
//   features.mjs exports isSiteOnly, siteOnlyAllows(method, path), siteKind and SITE_ONLY_MESSAGE.
//   api/v1.mjs answers 403 site_only for anything outside the list, and /session says the features.
//
// Proves, in order:
//   1. A new business is 'full'. Its owner and admin cannot change that; a person who runs the site can.
//   2. Once site-only, the owner and admin are refused flow controls, drafts, the email queue, team edits,
//      build requests, switching an App on, writing in one, and the Frequency link.
//   3. The site still works: playground, propose, comment, an approval with a second factor; so do
//      members, invites, machines and the name.
//   4. Mirror reads return the site rows and nothing about flows.
//   5. Another business stays 'full' and unchanged, and a business set back to 'full' gets its controls back.
//   6. The hosted /v1 refuses the assistants, build requests, Apps, flow requests and flow reads with
//      403 site_only without asking the database, still queues a site.propose, and leaves 'full' alone.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, missing, probe, root } from '../c0/_lib.mjs';

const NAME = 'hosted/site-only';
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
  ['owner', 'admin', 'helper', 'operator', 'other'].map((r, i) => [r, { id: uid(i + 1), email: `${r}@example.com` }]),
);
const SITE = 'prj_shop';
const FLOW = 'neighborhood-activation';
const SITES = [
  {
    id: SITE,
    name: 'Corner Shop',
    proposals: [{ id: 'p1', copy_id: 'c101', content_hash: 'a'.repeat(64), proposed_by: 'helper@example.com', checks: 'passed', status: 'open' }],
    releases: [],
  },
];
const MIRROR = {
  '/status': { data: {} },
  '/sites': { data: SITES },
  '/setup': { data: {} },
  '/decision-cards': { data: [] },
  '/supervisor': { data: { flows: [] } },
  '/runs': { data: [] },
  [`/flows/${FLOW}/drafts`]: { data: [] },
};
const SITE_KEYS = ['/decision-cards', '/setup', '/sites', '/status'];

await probe(NAME, async () => {
  const files = readdirSync(MIG).filter((f) => f.endsWith('.sql')).sort();
  if (!files.some((f) => /feature_sets/.test(f)))
    missing('hosted/supabase/migrations has no feature sets migration (row FW-C-245)');
  let features;
  try {
    features = await import(pathToFileURL(join(root, 'hosted/server/features.mjs')).href);
  } catch {
    missing('hosted/server/features.mjs is not there (row FW-C-245)');
  }
  const req = createRequire(join(root, 'package.json'));
  const { PGlite } = await import(pathToFileURL(req.resolve('@electric-sql/pglite')).href);
  const { pgcrypto } = await import(pathToFileURL(req.resolve('@electric-sql/pglite/contrib/pgcrypto')).href);
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(STUB);
  for (const p of Object.values(PEOPLE)) await db.query('insert into auth.users (id, email) values ($1, $2)', [p.id, p.email]);
  for (const f of files) await db.exec(readFileSync(join(MIG, f), 'utf8'));
  // The feature migration must be safe to run twice.
  await db.exec(readFileSync(join(MIG, files.find((f) => /feature_sets/.test(f))), 'utf8'));
  await db.query(`insert into public.fw_owners (email) values ($1)`, [PEOPLE.operator.email]);

  // Acting as someone, with the claims their token would carry. `mfa` is seconds since the second factor.
  const as = async (who, sql, params = [], { mfa = null } = {}) => {
    const p = PEOPLE[who];
    const now = Math.floor(Date.now() / 1000);
    const amr = [{ method: 'password', timestamp: now - 3600 }];
    if (mfa !== null) amr.unshift({ method: 'totp', timestamp: now - mfa });
    const claims = { sub: p.id, email: p.email, role: 'authenticated', aal: mfa === null ? 'aal1' : 'aal2', amr };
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
  const business = async (who, name, people = []) => {
    const [{ acc }] = await as(who, `select public.fw_create_account($1) as acc`, [name]);
    for (const r of people)
      await db.query(`insert into public.fw_members (account_id, user_id, email, role) values ($1, $2, $3, $4)`, [acc, PEOPLE[r].id, PEOPLE[r].email, r]);
    const [{ token }] = await as(who, `select public.fw_create_runner_token($1, 'mac') as token`, [acc]);
    await db.query('select public.fw_relay_ingest($1, $2, $3)', [token, MIRROR, {}]);
    return acc;
  };
  const acc = await business('owner', 'Corner Shop', ['admin', 'helper']);
  const full = await business('other', 'Whole Business');

  const ASK = `select public.fw_request($1, $2, $3, $4, '{}'::jsonb) as id`;
  const CAN = 'select public.fw_can($1, $2) as ok';
  const SET = 'select public.fw_set_account_features($1, $2)';
  const APP = `select enabled from public.fw_set_account_app($1, 'writers-block', $2)`;
  const PAGE = { type: 'writers-block', format: 'essay', source: 'idea', status: 'draft', original: '', brief: { confirmed: false, reader: '', idea: '', outcome: '', channel: '' }, sections: [] };
  const WRITE = `select id from public.writers_block_create_project($1, 'Notes', $2)`;
  const LINK = `select link_id from public.fw_create_frequency_link($1, $2, false)`;
  const featuresOf = async (who, id) => (await as(who, 'select * from public.fw_my_accounts()')).find((a) => a.id === id)?.features;
  const keysOf = async (who, id) =>
    (await as(who, 'select key from public.fw_mirror where account_id = $1 order by key', [id])).map((r) => r.key);

  // 1. Full by default, and only the people who run the site can change it.
  check((await featuresOf('owner', acc)) === 'full', 'a new business does not start with every feature');
  check((await codeOf('owner', APP, [acc, true])) === null, 'the owner of a full business could not switch an App on');
  const [{ link_id: link }] = await as('owner', LINK, [acc, 'space_shop']);
  await as('owner', `select public.fw_build_request($1, 'A thing', 'Build it', '')`, [acc]);
  for (const who of ['owner', 'admin', 'helper', 'other'])
    check((await codeOf(who, SET, [acc, 'site'])) === '42501', `${who} could change what the business gets`);
  check((await featuresOf('owner', acc)) === 'full', 'a refused change still changed the features');
  check((await codeOf('operator', SET, [acc, 'everything'])) === '22023', 'a made-up feature set was accepted');
  check((await codeOf('operator', SET, [acc, 'site'])) === null, 'a person who runs the site could not limit a business');
  check((await featuresOf('owner', acc)) === 'site' && (await featuresOf('other', full)) === 'full', 'the business list does not say which features each business has');

  // 2. Refused in the database, for the owner and the admin alike.
  for (const who of ['owner', 'admin']) {
    for (const action of ['control', 'drafts', 'email_queue'])
      check((await as(who, CAN, [acc, action]))[0].ok === false, `the ${who} of a site-only business may still ${action}`);
    for (const [kind, flow] of [['flow.enable', FLOW], ['flow.run', FLOW], ['draft.approve', FLOW], ['email-queue.stage', 'email-queue'], ['team.edit', 'all'], ['hunt.save', FLOW], ['supervisor.pause', 'all'], ['connection.email', 'all']])
      check((await codeOf(who, ASK, [acc, kind, flow, null])) === '42501', `the ${who} of a site-only business queued ${kind}`);
    check((await codeOf(who, `select public.fw_build_request($1, 'More', 'Build it', '')`, [acc])) === '42501', `the ${who} asked for a build`);
    check((await codeOf(who, APP, [acc, true])) === '42501', `the ${who} switched an App on`);
    check((await codeOf(who, WRITE, [acc, PAGE])) === 'PT403', `the ${who} wrote in an App`);
    check((await codeOf(who, LINK, [acc, 'space_again'])) === '42501', `the ${who} made a Frequency link`);
    check((await codeOf(who, `select public.fw_set_frequency_link_status($1, 'active')`, [link])) === '42501', `the ${who} switched the Frequency link back on`);
    check((await as(who, 'select id from public.fw_frequency_links where account_id = $1', [acc])).length === 0, `the ${who} can read the Frequency link`);
    check((await as(who, 'select id from public.fw_build_requests where account_id = $1', [acc])).length === 0, `the ${who} can read build requests`);
  }
  const [{ enabled }] = (await db.query(`select enabled from public.fw_account_apps where account_id = $1`, [acc])).rows;
  const [{ status: linkStatus }] = (await db.query(`select status from public.fw_frequency_links where id = $1`, [link])).rows;
  check(enabled === false && linkStatus === 'paused', `limiting the business left its App ${enabled ? 'on' : 'off'} and its Frequency link ${linkStatus}`);
  check((await db.query(`select 1 from public.fw_requests where account_id = $1`, [acc])).rows.length === 0, 'a refused request was still queued');

  // 3. The site, the people and the machine still work.
  for (const [who, kind] of [['owner', 'site.playground'], ['helper', 'site.propose'], ['helper', 'site.ask'], ['admin', 'site.comment'], ['owner', 'site.reset']])
    check((await codeOf(who, ASK, [acc, kind, 'all', SITE])) === null, `the ${who} of a site-only business could not queue ${kind}`);
  check((await codeOf('owner', ASK, [acc, 'site.publish', 'all', SITE])) === '42501', 'a publish was queued without an approval');
  check((await codeOf('admin', 'select public.fw_site_approve($1, $2, $3, $4)', [acc, SITE, 'publish', 'p1'])) === 'FW2FA', 'an approval went through without a second factor');
  check((await codeOf('admin', 'select public.fw_site_approve($1, $2, $3, $4)', [acc, SITE, 'publish', 'p1'], { mfa: 10 })) === null, 'an admin with a second factor could not approve a site change');
  check((await codeOf('owner', `select public.fw_create_invite($1, 'helper', null, null)`, [acc])) === null, 'the owner could not invite someone');
  check((await codeOf('admin', `select public.fw_create_runner_token($1, 'second mac')`, [acc])) === null, 'the admin could not add a machine');
  check((await codeOf('owner', `select public.fw_rename_account($1, 'Corner Shop Ltd')`, [acc])) === null, 'the owner could not rename the business');
  check((await as('helper', 'select user_id from public.fw_members where account_id = $1', [acc])).length === 3, 'members cannot see who is in the business');
  check((await as('admin', 'select id from public.fw_runners where account_id = $1', [acc])).length === 2, 'the admin cannot see the machines');

  // 4. Mirror reads: the site rows, nothing about flows.
  for (const who of ['owner', 'admin', 'helper']) {
    const keys = await keysOf(who, acc);
    check(JSON.stringify(keys) === JSON.stringify(SITE_KEYS), `the ${who} of a site-only business reads ${JSON.stringify(keys)}`);
  }

  // 5. A full business is unchanged, and full comes back whole.
  check((await keysOf('other', full)).length === Object.keys(MIRROR).length, 'a full business lost mirror rows');
  for (const action of ['control', 'drafts', 'email_queue', 'site_publish', 'members'])
    check((await as('other', CAN, [full, action]))[0].ok === true, `the owner of a full business may no longer ${action}`);
  check((await codeOf('other', ASK, [full, 'flow.enable', FLOW, null])) === null, 'a full business could not switch a flow on');
  check((await codeOf('other', APP, [full, true])) === null && (await codeOf('other', WRITE, [full, PAGE])) === null, 'a full business lost its Apps');
  check((await codeOf('other', LINK, [full, 'space_whole'])) === null, 'a full business could not make a Frequency link');
  check((await codeOf('operator', CAN, [full, 'control'])) === null && (await as('operator', CAN, [full, 'control']))[0].ok === false, 'running the site makes someone a member of every business');
  await as('operator', SET, [acc, 'full']);
  check((await as('admin', CAN, [acc, 'control']))[0].ok === true && (await keysOf('owner', acc)).length === Object.keys(MIRROR).length, 'a business set back to full did not get its controls and reads back');
  check((await as('owner', 'select id from public.fw_build_requests where account_id = $1', [acc])).length === 1, 'a business set back to full lost its build requests');

  // 6. The hosted /v1.
  const { siteOnlyAllows, siteKind } = features;
  for (const [method, path] of [['GET', '/session'], ['GET', '/accounts'], ['POST', `/accounts/${acc}/invites`], ['GET', `/accounts/${acc}/members`], ['POST', '/hosted/machines'], ['GET', `/hosted/requests/${uid(9)}`], ['GET', '/sites'], ['GET', '/status'], ['GET', '/decision-cards'], ['POST', `/sites/${SITE}/ask`], ['POST', `/sites/${SITE}/proposals/p1/publish`]])
    check(siteOnlyAllows(method, path) === true, `the list refuses ${method} ${path}`);
  for (const [method, path] of [['POST', '/assistant/console'], ['POST', '/assistant/setup'], ['POST', '/assistant/start'], ['GET', '/build-requests'], ['GET', '/apps'], ['POST', '/apps/writers-block/projects'], ['GET', '/supervisor'], ['GET', `/flows/${FLOW}/drafts`], ['POST', `/supervisor/flows/${FLOW}/enable`], ['POST', '/team/core/ceo'], ['POST', '/site-settings'], ['POST', '/sites'], ['GET', '/spend'], ['GET', '/runs']])
    check(siteOnlyAllows(method, path) === false, `the list allows ${method} ${path}`);
  check(siteKind('site.propose') && !siteKind('flow.edit') && !siteKind(undefined), 'siteKind is wrong');

  process.env.SUPABASE_URL = 'https://supa.example';
  process.env.SUPABASE_ANON_KEY = 'anon';
  const calls = [];
  let kind = 'site';
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ path: url.pathname, body: init.body ? JSON.parse(init.body) : undefined });
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/auth/v1/user') return json({ id: PEOPLE.owner.id, email: PEOPLE.owner.email });
    if (url.pathname.endsWith('/fw_my_accounts'))
      return json([{ id: acc, name: 'Corner Shop', role: 'owner', flows: null, ...(kind ? { features: kind } : {}) }]);
    if (url.pathname.endsWith('/fw_request')) return json(uid(78));
    if (url.pathname.endsWith('/fw_mirror'))
      return json([{ key: '/sites', envelope: { data: SITES, as_of: new Date().toISOString() }, synced_at: new Date().toISOString() }]);
    return json([]);
  };
  const api = await import(`${pathToFileURL(join(root, 'api/v1.mjs')).href}?probe=${Date.now()}`);
  const call = async (method, p, body) => {
    calls.length = 0;
    const res = await api[method](
      new Request(`https://flowweb.example/api/v1?__p=${p}`, {
        method,
        headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    const beyond = calls.filter((c) => c.path !== '/auth/v1/user' && !c.path.endsWith('/fw_my_accounts'));
    return { status: res.status, json: await res.json().catch(() => null), beyond, rpc: calls.find((c) => c.path.endsWith('/rpc/fw_request')) };
  };
  const REFUSED = [
    ['POST', 'assistant/console', { question: 'what are my flows?' }],
    ['POST', 'assistant/setup', { question: 'how do I start?' }],
    ['POST', 'assistant/start', { prompt: 'find me customers' }],
    ['GET', 'build-requests'],
    ['POST', 'build-requests', { title: 'A thing', what: 'Build it' }],
    ['GET', 'apps'],
    ['POST', 'apps/writers-block/projects', { title: 'Notes' }],
    ['POST', `supervisor/flows/${FLOW}/enable`, {}],
    ['POST', `supervisor/flows/${FLOW}/drafts/d1/approve`, {}],
    ['POST', `flows/email-queue/drafts`, {}],
    ['POST', 'team/core/ceo', { name: 'Ada' }],
    ['GET', 'supervisor'],
    ['GET', `flows/${FLOW}/drafts`],
  ];
  for (const [method, p, body] of REFUSED) {
    const r = await call(method, p, body);
    check(r.status === 403 && r.json?.error?.code === 'site_only', `${method} /${p} answered ${r.status} ${r.json?.error?.code} for a site-only business`);
    check(r.json.error.message === 'This business has the site workspace only.', `${method} /${p} says: ${r.json.error.message}`);
    check(r.beyond.length === 0, `${method} /${p} still reached ${r.beyond.map((c) => c.path).join(', ')}`);
  }
  let r = await call('POST', `sites/${SITE}/proposals`, { copy_id: 'c9', title: 'New banner', note: '' });
  check(r.status === 202 && r.rpc?.body?.p_kind === 'site.propose' && r.rpc.body.p_account === acc, `a site-only business could not propose: ${r.status} ${JSON.stringify(r.rpc?.body)}`);
  r = await call('GET', 'sites');
  check(r.status === 200 && r.json?.data?.[0]?.id === SITE, `a site-only business could not read its sites: ${r.status}`);
  r = await call('GET', 'session');
  check(r.status === 200 && r.json?.data?.account?.features === 'site', `/session does not say the business is site-only: ${JSON.stringify(r.json?.data?.account)}`);

  // 'full', and a database that does not say yet (the migration not applied), behave as before.
  for (const k of ['full', null]) {
    kind = k;
    r = await call('POST', `supervisor/flows/${FLOW}/enable`, {});
    check(r.status === 202 && r.rpc?.body?.p_kind === 'flow.enable', `a ${k ?? 'not yet migrated'} business could not switch a flow on: ${r.status}`);
    r = await call('GET', 'build-requests');
    check(r.status === 200, `a ${k ?? 'not yet migrated'} business could not read build requests: ${r.status}`);
    r = await call('GET', 'session');
    check(r.json?.data?.account?.features === 'full', `/session says ${r.json?.data?.account?.features} for a ${k ?? 'not yet migrated'} business`);
  }
});
