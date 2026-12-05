import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const migrations = new URL('../supabase/migrations/', import.meta.url);

test('Writers Block authorizes activation and private, revision-checked projects', async (t) => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());

  await db.exec(`
    create schema auth;
    create schema extensions;
    create extension pgcrypto with schema extensions;
    create role anon nologin;
    create role authenticated nologin;
    grant usage on schema auth, extensions, public to anon, authenticated;
    create table auth.users (id uuid primary key, email text);
    create function auth.jwt() returns jsonb language sql stable as
      $f$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $f$;
    create function auth.uid() returns uuid language sql stable as
      $f$ select nullif(auth.jwt() ->> 'sub', '')::uuid $f$;
  `);
  for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  const migration = new URL('0017_flowweb_apps_writers_block.sql', migrations);
  await db.exec(readFileSync(migration, 'utf8'));

  const uuid = (suffix) => `00000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`;
  const [account, other, owner, admin, helper, viewer, scoped, outsider] =
    Array.from({ length: 8 }, (_, index) => uuid(index + 1));
  await db.query("insert into public.fw_accounts(id,name) values ($1,'One'),($2,'Two')", [account, other]);
  for (const [user, role, scope] of [
    [owner, 'owner', null], [admin, 'admin', null], [helper, 'helper', null], [viewer, 'viewer', null],
    [scoped, 'helper', ['morning']],
  ]) {
    await db.query("insert into public.fw_members(account_id,user_id,email,role,flows) values ($1,$2,$3,$4,$5)", [
      account, user, `${user}@example.test`, role, scope,
    ]);
  }
  await db.query("insert into public.fw_members(account_id,user_id,email,role) values ($1,$2,'outsider@example.test','owner')", [other, outsider]);

  async function actAs(user, role = 'authenticated', isAnonymous = false) {
    await db.exec(`reset role; set role ${role}`);
    await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: user, is_anonymous: isAnonymous })]);
  }
  const deny = (promise, code) => assert.rejects(promise, (error) => error.code === code);
  const toggle = (enabled, accountId = account) =>
    db.query("select * from public.fw_set_account_app($1,'writers-block',$2)", [accountId, enabled]);
  const document = (original) => ({
    type: 'writers-block',
    format: 'essay',
    source: 'draft',
    status: 'draft',
    original,
    brief: { reader: '', idea: '', outcome: '', channel: '', confirmed: false },
    sections: [{ id: 'intro', title: 'Introduction', purpose: '', text: '', skipped: false }],
  });
  const create = (title = '', content = document('first')) =>
    db.query('select * from public.writers_block_create_project($1,$2,$3)', [account, title, content]);

  await actAs(owner);
  await deny(create(), 'PT403');
  assert.equal((await toggle(true)).rows[0].enabled, true);
  await actAs(admin);
  assert.equal((await toggle(false)).rows[0].enabled, false);
  assert.equal((await toggle(true)).rows[0].enabled, true);
  await deny(toggle(true, other), '42501');
  await deny(db.query("select * from public.fw_set_account_app($1,'unknown',true)", [account]), '22023');

  await actAs(helper);
  await deny(toggle(false), '42501');
  await deny(create('', {}), '23514');
  const malformed = document('bad draft');
  malformed.sections.push(malformed.sections[0]);
  await deny(create('', malformed), '23514');
  const oversized = { ...document('big draft'), extra: 'a'.repeat(1_100_000) };
  await deny(create('', oversized), '23514');
  const { id } = (await create()).rows[0];
  const edit = (revision, content = document('second')) =>
    db.query('select * from public.writers_block_update_project($1,$2,$3,$4,$5)', [account, id, revision, 'Draft', content]);
  const load = () => db.query('select * from public.writers_block_projects where id=$1', [id]);
  const exportRevision = (revision) =>
    db.query('select * from public.writers_block_export_project($1,$2,$3)', [account, id, revision]);
  const remove = (revision) =>
    db.query('select * from public.writers_block_delete_project($1,$2,$3)', [account, id, revision]);

  assert.equal((await load()).rows[0].revision, 1);
  await deny(db.query("update public.writers_block_projects set title='bypass' where id=$1", [id]), '42501');
  assert.equal((await edit(1)).rows[0].revision, 2);
  await deny(edit(1, document('stale')), 'PT409');
  await deny(remove(1), 'PT409');
  assert.deepEqual((await load()).rows[0].content, document('second'));
  assert.deepEqual((await exportRevision(1)).rows[0].content, document('first'));
  await deny(exportRevision(3), 'PT404');

  for (const user of [owner, admin, viewer, scoped, outsider]) {
    await actAs(user);
    assert.equal((await load()).rows.length, 0);
    await deny(exportRevision(1), 'PT404');
    await deny(edit(2), [owner, admin].includes(user) ? 'PT404' : '42501');
  }
  await actAs(scoped);
  await deny(create(), '42501');
  assert.equal((await db.query('select * from public.fw_account_apps')).rows.length, 0);
  await actAs(viewer);
  await deny(create(), '42501');
  await actAs(helper, 'authenticated', true);
  await deny(create(), '42501');
  await deny(exportRevision(1), 'PT404');
  await actAs(helper, 'anon');
  await deny(load(), '42501');
  await deny(exportRevision(1), '42501');

  await actAs(admin);
  await toggle(false);
  await actAs(helper);
  await deny(edit(2), 'PT403');
  await deny(remove(2), 'PT403');
  await deny(create(), 'PT403');
  assert.equal((await load()).rows.length, 1);
  assert.deepEqual((await exportRevision(1)).rows[0].content, document('first'));
  assert.deepEqual((await exportRevision(2)).rows[0].content, document('second'));

  await actAs(owner);
  await toggle(true);
  await actAs(helper);
  assert.equal((await remove(2)).rows[0].id, id);
  await deny(exportRevision(1), 'PT404');
  await db.exec('reset role');
  assert.equal((await db.query('select * from fw_apps_private.writers_block_revisions')).rows.length, 0);

});
