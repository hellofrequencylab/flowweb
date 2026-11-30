// Probe for FW-C-182 (what a client's people may ask for about their site from flowweb.app, and only an owner
// or admin with a second factor can approve making an exact preview live): `pnpm probe hosted/site-client`.
// probe-timeout-s: 300
// Tier 0.
// Surfaces: hosted/supabase/migrations/0001..0016 run in order inside PGlite under a small stand-in for
// Supabase's auth schema, so the approval rule is checked in a real database; hosted/server/sites.mjs;
// and api/v1.mjs against a fetch stub. The page that uses these is another row.
//
// The surface this probe expects:
//   Migration 0016 adds the request kinds site.playground, site.reset, site.propose, site.comment,
//   site.publish and site.undo, the fw_can actions site_propose (owner, admin, helper), site_comment (every
//   role) and site_publish (owner, admin), the table fw_site_approvals, and
//   fw_site_approve(account, site, 'publish' | 'undo', target) -> request id, which reads the site from the
//   mirror row '/sites' ({ data: [{ id, proposals: [{ id, copy_id, content_hash, proposed_by, checks, status }],
//   releases: [{ id, copy_id, content_hash, current }] }] }) and raises 42501, FW2FA, FWNOT, FWCHK, FWSLF or
//   FWUSE. The queued request is { kind, flow 'all', draft_id: site, payload: { target, approval } }.
//   sites.mjs exports SITE_ACTIONS, siteCan, siteRequestOf, siteApprovalOf, approvalRefusal, siteFwdCallFor.
//   api/v1.mjs serves POST /v1/sites/{site}/proposals/{id}/publish and .../releases/{id}/restore through
//   fw_site_approve, and queues the other four through fw_request.
//
// Proves, in order:
//   1. Helpers can make a playground and propose; viewers can only comment; flow-only members can do neither.
//   2. Nobody, the owner included, can queue a publish or an undo without the approval function.
//   3. An approval is refused for a helper, without a second factor, with an old one, when the checks have
//      not passed, and for the person who proposed the change.
//   4. A good approval queues one request bound to the copy and content hash the machine reported, not to
//      anything the caller sent; the same content cannot be approved twice, and one second factor pays for
//      one approval.
//   5. Undo needs the same approval, and the live release cannot be "put back".
//   6. The relay's fwd calls (under /projects/{site}/site) carry the signed-in email and the database's approval; a made-up approval maps
//      to nothing.
//   7. The server's role table and the database agree.
//   8. The hosted /v1 routes.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, missing, probe, root } from '../c0/_lib.mjs';

const NAME = 'hosted/site-client';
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
const ROLES = ['owner', 'admin', 'helper', 'viewer'];
const SITE = 'prj_shop';
const HASH = (c) => c.repeat(64);
const SITES = [
  {
    id: SITE,
    name: 'Corner Shop',
    proposals: [
      { id: 'p1', copy_id: 'c101', content_hash: HASH('a'), proposed_by: 'helper@example.com', checks: 'passed', status: 'open' },
      { id: 'p2', copy_id: 'c102', content_hash: HASH('b'), proposed_by: 'helper@example.com', checks: 'running', status: 'open' },
      { id: 'p3', copy_id: 'c103', content_hash: HASH('c'), proposed_by: 'Admin@Example.com', checks: 'passed', status: 'open' },
    ],
    releases: [
      { id: 'rel_0001', copy_id: 'c001', content_hash: HASH('d'), current: false },
      { id: 'rel_0002', copy_id: 'c002', content_hash: HASH('e'), current: true },
    ],
  },
];

await probe(NAME, async () => {
  const files = readdirSync(MIG).filter((f) => f.endsWith('.sql')).sort();
  if (!files.some((f) => /site_approvals/.test(f)))
    missing('hosted/supabase/migrations has no site approvals migration (row FW-C-182)');
  let sites;
  try {
    sites = await import(pathToFileURL(join(root, 'hosted/server/sites.mjs')).href);
  } catch {
    missing('hosted/server/sites.mjs is not there (row FW-C-182)');
  }
  const req = createRequire(join(root, 'package.json'));
  const { PGlite } = await import(pathToFileURL(req.resolve('@electric-sql/pglite')).href);
  const { pgcrypto } = await import(pathToFileURL(req.resolve('@electric-sql/pglite/contrib/pgcrypto')).href);
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(STUB);
  for (const p of Object.values(PEOPLE)) await db.query('insert into auth.users (id, email) values ($1, $2)', [p.id, p.email]);
  for (const f of files) await db.exec(readFileSync(join(MIG, f), 'utf8'));

  // Acting as someone, with the claims their token would carry. `mfa` is seconds since the second factor.
  const as = async (who, sql, params = [], { mfa = null, method = 'totp' } = {}) => {
    const p = PEOPLE[who];
    const now = Math.floor(Date.now() / 1000);
    const amr = [{ method: 'password', timestamp: now - 3600 }];
    if (mfa !== null) amr.unshift({ method, timestamp: now - mfa });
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

  const [{ acc }] = await as('owner', `select public.fw_create_account('Corner Shop') as acc`);
  for (const r of ['admin', 'helper', 'viewer'])
    await db.query(`insert into public.fw_members (account_id, user_id, email, role) values ($1, $2, $3, $4)`, [acc, PEOPLE[r].id, PEOPLE[r].email, r]);
  await db.query(
    `insert into public.fw_members (account_id, user_id, email, role, flows) values ($1, $2, $3, 'helper', '{some-flow}')`,
    [acc, PEOPLE.flowhelper.id, PEOPLE.flowhelper.email],
  );
  const [{ token }] = await as('owner', `select public.fw_create_runner_token($1, 'mac') as token`, [acc]);
  await db.query('select public.fw_relay_ingest($1, $2, $3)', [token, { '/status': { data: {} }, '/sites': { data: SITES } }, {}]);

  // 1. Who may ask for what.
  const ASK = `select public.fw_request($1, $2, 'all', $3, '{}'::jsonb) as id`;
  for (const kind of ['site.playground', 'site.reset', 'site.propose']) {
    check((await codeOf('helper', ASK, [acc, kind, SITE])) === null, `a helper could not queue ${kind}`);
    check((await codeOf('viewer', ASK, [acc, kind, SITE])) === '42501', `a viewer could queue ${kind}`);
  }
  check((await codeOf('viewer', ASK, [acc, 'site.comment', SITE])) === null, 'a viewer could not comment');
  for (const kind of ['site.playground', 'site.comment'])
    check((await codeOf('flowhelper', ASK, [acc, kind, SITE])) === '42501', `a one-flow member could queue ${kind}`);

  // 2. No approval, no publish.
  for (const kind of ['site.publish', 'site.undo'])
    check((await codeOf('owner', ASK, [acc, kind, SITE])) === '42501', `the owner queued ${kind} without an approval`);

  // 3. Refusals.
  const APPROVE = 'select public.fw_site_approve($1, $2, $3, $4) as id';
  const pub = (who, target, opts) => codeOf(who, APPROVE, [acc, SITE, 'publish', target], opts);
  check((await pub('helper', 'p1', { mfa: 10 })) === '42501', 'a helper with a second factor could approve');
  check((await pub('viewer', 'p1', { mfa: 10 })) === '42501', 'a viewer could approve');
  check((await pub('admin', 'p1')) === 'FW2FA', 'an admin approved without a second factor');
  check((await pub('admin', 'p1', { mfa: 600 })) === 'FW2FA', 'a ten-minute-old second factor was accepted');
  check((await pub('admin', 'p1', { mfa: 10, method: 'otp' })) === 'FW2FA', 'an email code counted as a second factor');
  check((await pub('admin', 'p2', { mfa: 10 })) === 'FWCHK', 'a proposal whose checks are still running was approved');
  check((await pub('admin', 'p3', { mfa: 10 })) === 'FWSLF', 'the proposer approved their own proposal');
  check((await pub('admin', 'nope', { mfa: 10 })) === 'FWNOT', 'an unknown proposal was approved');
  check((await db.query('select 1 from public.fw_site_approvals')).rows.length === 0, 'a refused approval left a row');

  // 4. A good approval, bound to what the machine reported, once.
  const [{ id: rid }] = await as('admin', APPROVE, [acc, SITE, 'publish', 'p1'], { mfa: 20 });
  const [queuedReq] = (await db.query('select * from public.fw_requests where id = $1', [rid])).rows;
  const a = queuedReq?.payload?.approval ?? {};
  check(queuedReq?.kind === 'site.publish' && queuedReq.draft_id === SITE && queuedReq.payload.target === 'p1', 'the approval did not queue a site.publish for the proposal');
  check(a.copy_id === 'c101' && a.content_hash === HASH('a') && a.site_id === SITE, `the approval is not bound to the reported copy and hash: ${JSON.stringify(a)}`);
  check(a.approver === 'admin@example.com' && a.approver_role === 'admin' && a.method === 'totp' && a.surface === 'flowweb.app', 'the approval does not say who approved and how');
  const life = (Date.parse(a.expires_at) - Date.parse(a.approved_at)) / 60000;
  check(Math.abs(life - 60) < 0.01, `the approval lasts ${life} minutes, not 60`);
  check((await pub('owner', 'p1', { mfa: 30 })) === 'FWUSE', 'the same content was approved twice');
  check((await pub('owner', 'p3', { mfa: 20, method: 'mfa/webauthn' })) === null, 'an owner with a passkey could not approve');
  const [{ method: m2 }] = (await db.query(`select method from public.fw_site_approvals where target_id = 'p3'`)).rows;
  check(m2 === 'passkey', `a passkey approval was recorded as ${m2}`);

  // 5. Undo.
  const undo = (who, target, opts) => codeOf(who, APPROVE, [acc, SITE, 'undo', target], opts);
  check((await undo('admin', 'rel_0001', { mfa: 20 })) === 'FW2FA', 'one second factor paid for two approvals');
  check((await undo('admin', 'rel_0002', { mfa: 5 })) === 'FWCHK', 'the live release could be put back');
  check((await undo('helper', 'rel_0001', { mfa: 5 })) === '42501', 'a helper could undo');
  check((await undo('admin', 'rel_0001', { mfa: 5 })) === null, 'an admin with a fresh second factor could not undo');
  check((await as('viewer', 'select id from public.fw_site_approvals')).length === 3, 'members cannot read the approvals of their business');

  // 6. What the relay hands to fwd.
  await as('helper', `select public.fw_request($1, 'site.propose', 'all', $2, $3)`, [acc, SITE, { copy_id: 'c9', title: 'New banner', note: '', by: 'owner@example.com' }]);
  const taken = (await db.query('select * from public.fw_relay_take($1, 50)', [token])).rows;
  const callOf = (pred) => sites.siteFwdCallFor(taken.find(pred));
  const proposeCall = callOf((r) => r.kind === 'site.propose' && r.payload.title);
  check(proposeCall?.path === `/projects/${SITE}/site/proposals` && proposeCall.body.by === 'helper@example.com', `propose is not stamped with the signed-in email: ${JSON.stringify(proposeCall)}`);
  const pubCall = callOf((r) => r.id === rid);
  check(pubCall?.path === `/projects/${SITE}/site/proposals/p1/publish` && pubCall.body.approval.id === a.id, 'the publish call does not carry the approval');
  const undoCall = callOf((r) => r.kind === 'site.undo');
  check(undoCall?.path === `/projects/${SITE}/site/releases/rel_0001/restore` && undoCall.body.approval.copy_id === 'c001', 'the undo call is wrong');
  const real = taken.find((r) => r.id === rid);
  for (const [why, forged] of [
    ['another site', { ...real, draft_id: 'prj_other' }],
    ['another approver', { ...real, created_by: 'helper@example.com' }],
    ['no approval', { ...real, payload: { target: 'p1' } }],
    ['an undo approval', { ...real, payload: { target: 'p1', approval: { ...a, action: 'undo' } } }],
  ])
    check(sites.siteFwdCallFor(forged) === null, `a publish request with ${why} still maps to a fwd call`);

  // 7. The server's role table and the database agree.
  for (const action of ['site_propose', 'site_comment', 'site_publish'])
    for (const role of ROLES) {
      const [{ ok }] = await as(role, 'select public.fw_can($1, $2) as ok', [acc, action]);
      check(sites.siteCan(role, action) === ok, `${role} / ${action}: the database says ${ok}, the server ${sites.siteCan(role, action)}`);
    }

  // 8. The hosted /v1.
  process.env.SUPABASE_URL = 'https://supa.example';
  process.env.SUPABASE_ANON_KEY = 'anon';
  const calls = [];
  let refuse = null;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path: url.pathname, body });
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/auth/v1/user') return json({ id: PEOPLE.admin.id, email: PEOPLE.admin.email });
    if (url.pathname.endsWith('/fw_my_accounts')) return json([{ id: acc, name: 'Corner Shop', role: 'admin', flows: null }]);
    if (url.pathname.endsWith('/fw_site_approve')) return refuse ? json({ code: refuse, message: 'no' }, 400) : json(uid(77));
    if (url.pathname.endsWith('/fw_request')) return json(uid(78));
    return json({ message: 'unexpected' }, 500);
  };
  const api = await import(`${pathToFileURL(join(root, 'api/v1.mjs')).href}?probe=${Date.now()}`);
  const post = async (p, body = {}) => {
    calls.length = 0;
    const res = await api.POST(
      new Request(`https://flowweb.example/api/v1?__p=${p}`, { method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    );
    return { status: res.status, json: await res.json(), rpc: calls.find((c) => c.path.includes('/rpc/fw_site_approve') || c.path.endsWith('/rpc/fw_request')) };
  };
  let r = await post(`sites/${SITE}/proposals/p1/publish`, { copy_id: 'evil', content_hash: 'evil' });
  check(r.status === 202 && r.json.data?.request_id === uid(77), `publish answered ${r.status}`);
  check(JSON.stringify(r.rpc?.body) === JSON.stringify({ p_account: acc, p_site: SITE, p_action: 'publish', p_target: 'p1' }), `publish sent more than the target to the database: ${JSON.stringify(r.rpc?.body)}`);
  r = await post(`sites/${SITE}/releases/rel_0001/restore`);
  check(r.rpc?.body?.p_action === 'undo' && r.rpc.body.p_target === 'rel_0001', 'restore did not ask for an undo approval');
  for (const [state, status, code] of [['FW2FA', 403, 'step_up'], ['FWSLF', 403, 'self_approval'], ['42501', 403, 'forbidden'], ['FWCHK', 409, 'not_ready'], ['FWUSE', 409, 'already_approved'], ['FWNOT', 404, 'not_found']]) {
    refuse = state;
    r = await post(`sites/${SITE}/proposals/p1/publish`);
    check(r.status === status && r.json.error?.code === code, `${state} answered ${r.status} ${r.json.error?.code}, expected ${status} ${code}`);
    check(!/[–—]/.test(r.json.error.message), `the ${code} message has a dash in it`);
  }
  refuse = null;
  r = await post(`sites/${SITE}/proposals`, { copy_id: 'c9', title: ' New banner ', note: '' });
  check(r.status === 202 && r.rpc?.body?.p_kind === 'site.propose' && r.rpc.body.p_draft_id === SITE && r.rpc.body.p_payload.title === 'New banner', `propose was not queued: ${JSON.stringify(r.rpc?.body)}`);
  r = await post(`sites/${SITE}/proposals`, { copy_id: 'c9', title: '' });
  check(r.status === 400, 'a proposal with no title was accepted');
  r = await post(`sites/${SITE}/playgrounds/c9/reset`);
  check(r.rpc?.body?.p_kind === 'site.reset' && r.rpc.body.p_payload.copy_id === 'c9', 'reset was not queued');
});
