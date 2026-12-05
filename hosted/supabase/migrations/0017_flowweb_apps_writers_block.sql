-- Hosted Apps activation and user-private Writers Block projects.
-- A missing activation row means disabled. Disabling preserves all saved revisions.
begin;

create schema if not exists fw_apps_private;
revoke all on schema fw_apps_private from public, anon, authenticated;

create or replace function fw_apps_private.valid_writers_block_content(p_content jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  brief jsonb := p_content -> 'brief';
  sections jsonb := p_content -> 'sections';
  section jsonb;
  section_id text;
  ids text[] := '{}';
begin
  if jsonb_typeof(p_content) is distinct from 'object'
     or octet_length(p_content::text) > 1100000
     or (p_content ->> 'type') is distinct from 'writers-block'
     or not coalesce(p_content ->> 'format' in ('essay', 'explainer'), false)
     or not coalesce(p_content ->> 'source' in ('idea', 'notes', 'draft'), false)
     or not coalesce(p_content ->> 'status' in ('draft', 'finished'), false)
     or jsonb_typeof(p_content -> 'original') is distinct from 'string'
     or length(p_content ->> 'original') > 500000
     or jsonb_typeof(brief) is distinct from 'object'
     or jsonb_typeof(brief -> 'confirmed') is distinct from 'boolean'
     or jsonb_typeof(sections) is distinct from 'array' then
    return false;
  end if;
  if jsonb_array_length(sections) > 100 or exists (
    select 1 from unnest(array['reader', 'idea', 'outcome', 'channel']) as keys(key)
     where jsonb_typeof(brief -> key) is distinct from 'string' or length(brief ->> key) > 8000
  ) then
    return false;
  end if;
  for section in select value from jsonb_array_elements(sections) loop
    section_id := section ->> 'id';
    if jsonb_typeof(section) is distinct from 'object'
       or jsonb_typeof(section -> 'id') is distinct from 'string'
       or length(section_id) not between 1 and 128 or section_id = any(ids)
       or jsonb_typeof(section -> 'title') is distinct from 'string' or length(section ->> 'title') > 500
       or jsonb_typeof(section -> 'purpose') is distinct from 'string' or length(section ->> 'purpose') > 8000
       or jsonb_typeof(section -> 'text') is distinct from 'string' or length(section ->> 'text') > 500000
       or jsonb_typeof(section -> 'skipped') is distinct from 'boolean' then
      return false;
    end if;
    ids := array_append(ids, section_id);
  end loop;
  return true;
end;
$$;

create table if not exists public.fw_account_apps (
  account_id uuid not null references public.fw_accounts (id) on delete cascade,
  app_key text not null check (app_key ~ '^[a-z][a-z0-9-]{0,63}$'),
  enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (account_id, app_key)
);

create table if not exists public.writers_block_projects (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.fw_accounts (id) on delete cascade,
  owner_id uuid not null,
  title text not null check (length(btrim(title)) <= 200),
  content jsonb not null check (fw_apps_private.valid_writers_block_content(content)),
  revision integer not null default 1 check (revision > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists writers_block_projects_owner_recent
  on public.writers_block_projects (account_id, owner_id, updated_at desc, id);

create table if not exists fw_apps_private.writers_block_revisions (
  project_id uuid not null references public.writers_block_projects (id) on delete cascade,
  revision integer not null,
  title text not null,
  content jsonb not null,
  updated_at timestamptz not null,
  primary key (project_id, revision)
);

alter table public.fw_account_apps enable row level security;
alter table public.writers_block_projects enable row level security;
alter table fw_apps_private.writers_block_revisions enable row level security;

revoke all on public.fw_account_apps, public.writers_block_projects from public, anon, authenticated;
revoke all on fw_apps_private.writers_block_revisions from public, anon, authenticated;
grant select on public.fw_account_apps, public.writers_block_projects to authenticated;

drop policy if exists member_reads_account_apps on public.fw_account_apps;
create policy member_reads_account_apps on public.fw_account_apps for select to authenticated
  using (public.fw_can_see(account_id, null));

drop policy if exists author_reads_writers_block_projects on public.writers_block_projects;
create policy author_reads_writers_block_projects on public.writers_block_projects for select to authenticated
  using (owner_id = (select public.fw_uid()) and public.fw_can_see(account_id, null));

-- Lock the current membership so removal or role changes cannot overtake an in-flight write.
create or replace function fw_apps_private.require_account_writer(p_account_id uuid, p_admin_only boolean)
returns void language plpgsql set search_path = '' as $$
begin
  perform 1 from public.fw_members m
   where m.account_id = p_account_id and m.user_id = public.fw_uid()
     and m.flows is null
     and (m.role in ('owner', 'admin') or (not p_admin_only and m.role = 'helper'))
   for share;
  if not found then
    raise exception 'Account access denied' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.fw_set_account_app(
  p_account_id uuid, p_app_key text, p_enabled boolean
) returns setof public.fw_account_apps
language plpgsql security definer set search_path = '' as $$
begin
  perform fw_apps_private.require_account_writer(p_account_id, true);
  if p_app_key is distinct from 'writers-block' or p_enabled is null then
    raise exception 'Invalid app activation' using errcode = '22023';
  end if;
  return query
    insert into public.fw_account_apps (account_id, app_key, enabled)
    values (p_account_id, p_app_key, p_enabled)
    on conflict (account_id, app_key) do update
      set enabled = excluded.enabled, updated_at = clock_timestamp()
    returning *;
end;
$$;

-- A shared lock lets independent projects save in parallel and serializes writes against disable.
create or replace function fw_apps_private.require_writers_block_enabled(p_account_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform fw_apps_private.require_account_writer(p_account_id, false);
  perform 1 from public.fw_account_apps a
   where a.account_id = p_account_id and a.app_key = 'writers-block' and a.enabled
   for share;
  if not found then
    raise exception 'Writers Block is disabled' using errcode = 'PT403';
  end if;
end;
$$;

create or replace function fw_apps_private.snapshot_writers_block_project()
returns trigger language plpgsql set search_path = '' as $$
begin
  insert into fw_apps_private.writers_block_revisions (project_id, revision, title, content, updated_at)
  values (new.id, new.revision, new.title, new.content, new.updated_at);
  return new;
end;
$$;

drop trigger if exists snapshot_writers_block_project on public.writers_block_projects;
create trigger snapshot_writers_block_project
  after insert or update on public.writers_block_projects
  for each row execute function fw_apps_private.snapshot_writers_block_project();

create or replace function public.writers_block_create_project(
  p_account_id uuid, p_title text, p_content jsonb
) returns setof public.writers_block_projects
language plpgsql security definer set search_path = '' as $$
begin
  perform fw_apps_private.require_writers_block_enabled(p_account_id);
  return query
    insert into public.writers_block_projects (account_id, owner_id, title, content)
    values (p_account_id, public.fw_uid(), btrim(p_title), p_content)
    returning *;
end;
$$;

-- Lock the project after checking activation, so simultaneous editors compare against the actual
-- revision that is available to change. A stale request never writes a project or its history.
create or replace function fw_apps_private.require_writers_block_revision(
  p_account_id uuid, p_project_id uuid, p_expected_revision integer
) returns void language plpgsql set search_path = '' as $$
declare
  saved_revision integer;
begin
  perform fw_apps_private.require_writers_block_enabled(p_account_id);
  select p.revision into saved_revision from public.writers_block_projects p
   where p.account_id = p_account_id and p.id = p_project_id and p.owner_id = public.fw_uid()
   for update;
  if not found then
    raise exception 'Project not found' using errcode = 'PT404';
  end if;
  if saved_revision is distinct from p_expected_revision then
    raise exception 'Project revision changed' using errcode = 'PT409';
  end if;
end;
$$;

create or replace function public.writers_block_update_project(
  p_account_id uuid, p_project_id uuid, p_expected_revision integer, p_title text, p_content jsonb
) returns setof public.writers_block_projects
language plpgsql security definer set search_path = '' as $$
begin
  perform fw_apps_private.require_writers_block_revision(p_account_id, p_project_id, p_expected_revision);
  return query
    update public.writers_block_projects p
       set title = btrim(p_title), content = p_content, revision = p.revision + 1,
           updated_at = clock_timestamp()
     where p.account_id = p_account_id and p.id = p_project_id and p.owner_id = public.fw_uid()
    returning p.*;
end;
$$;

create or replace function public.writers_block_delete_project(
  p_account_id uuid, p_project_id uuid, p_expected_revision integer
) returns setof public.writers_block_projects
language plpgsql security definer set search_path = '' as $$
begin
  perform fw_apps_private.require_writers_block_revision(p_account_id, p_project_id, p_expected_revision);
  return query
    delete from public.writers_block_projects p
     where p.account_id = p_account_id and p.id = p_project_id and p.owner_id = public.fw_uid()
    returning p.*;
end;
$$;

-- Export reads a saved revision by its exact number and stays available while disabled.
create or replace function public.writers_block_export_project(
  p_account_id uuid, p_project_id uuid, p_expected_revision integer
) returns setof public.writers_block_projects
language plpgsql stable security definer set search_path = '' as $$
begin
  return query
    select p.id, p.account_id, p.owner_id, r.title, r.content, r.revision, p.created_at, r.updated_at
      from public.writers_block_projects p
      join fw_apps_private.writers_block_revisions r on r.project_id = p.id
     where p.account_id = p_account_id and p.id = p_project_id and p.owner_id = public.fw_uid()
       and public.fw_can_see(p.account_id, null)
       and r.revision = p_expected_revision;
  if not found then
    raise exception 'Project revision not found' using errcode = 'PT404';
  end if;
end;
$$;

revoke all on function
  fw_apps_private.valid_writers_block_content(jsonb),
  fw_apps_private.require_account_writer(uuid, boolean),
  fw_apps_private.require_writers_block_enabled(uuid),
  fw_apps_private.require_writers_block_revision(uuid, uuid, integer),
  fw_apps_private.snapshot_writers_block_project(),
  public.fw_set_account_app(uuid, text, boolean),
  public.writers_block_create_project(uuid, text, jsonb),
  public.writers_block_update_project(uuid, uuid, integer, text, jsonb),
  public.writers_block_delete_project(uuid, uuid, integer),
  public.writers_block_export_project(uuid, uuid, integer)
from public, anon, authenticated;

grant execute on function
  public.fw_set_account_app(uuid, text, boolean),
  public.writers_block_create_project(uuid, text, jsonb),
  public.writers_block_update_project(uuid, uuid, integer, text, jsonb),
  public.writers_block_delete_project(uuid, uuid, integer),
  public.writers_block_export_project(uuid, uuid, integer)
to authenticated;

commit;
