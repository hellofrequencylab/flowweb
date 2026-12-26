-- FlowWeb hosted, migration 0018 (row FW-C-245): a business can be limited to the site workspace.
--
-- Some businesses on flowweb.app are clients who get one thing: a safe way to change their own website
-- (playgrounds, propose, comment, ask, approve a publish or an undo), plus their people and their machine.
-- A business with features = 'site' gets only that. Everything else (flows, drafts, the Office, hunts,
-- the email queue, build requests, Apps) is refused here in the database, not only hidden on the screens,
-- so a browser cannot talk its way around it.
--
-- Who may change a business's features: only the people who run this FlowWeb site (fw_owners, filled by
-- hand in the SQL editor). Never the business's own owner, or a client could switch the rest back on.
-- Every business made before this migration, and every new one, starts as 'full'. Safe to run twice.

alter table public.fw_accounts add column if not exists features text not null default 'full';
alter table public.fw_accounts drop constraint if exists fw_accounts_features_check;
alter table public.fw_accounts add constraint fw_accounts_features_check check (features in ('full', 'site'));

create or replace function public.fw_features(p_account uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select a.features from public.fw_accounts a where a.id = p_account), 'full');
$$;

-- What a site-only business may still do. Anything not named here is refused.
create or replace function public.fw_site_only_allows(p_action text) returns boolean
language sql immutable set search_path = '' as $$
  select p_action in ('delete', 'members', 'machines', 'rename', 'site_propose', 'site_comment', 'site_publish');
$$;

-- Same table as 0016, plus the feature set.
create or replace function public.fw_can(p_account uuid, p_action text, p_flow text default null) returns boolean
language sql stable security definer set search_path = '' as $$
  select (public.fw_features(p_account) = 'full' or public.fw_site_only_allows(p_action))
     and exists (
    select 1 from public.fw_members m
     where m.account_id = p_account and m.user_id = public.fw_uid()
       and (m.flows is null or (p_flow is not null and p_flow = any (m.flows)))
       and case p_action
             when 'delete' then m.role = 'owner'
             when 'members' then m.role in ('owner', 'admin')
             when 'machines' then m.role in ('owner', 'admin')
             when 'rename' then m.role in ('owner', 'admin')
             when 'control' then m.role in ('owner', 'admin')
             when 'drafts' then m.role in ('owner', 'admin', 'helper')
             when 'email_queue' then m.role = 'owner'
             when 'site_propose' then m.role in ('owner', 'admin', 'helper')
             when 'site_comment' then m.role in ('owner', 'admin', 'helper', 'viewer')
             when 'site_publish' then m.role in ('owner', 'admin')
             else false
           end);
$$;

-- The mirror rows a site-only business may read: its sites, the machine's status and the setup checklist.
create or replace function public.fw_site_only_reads(p_key text) returns boolean
language sql immutable set search_path = '' as $$
  select p_key in ('/sites', '/status', '/setup', '/connections', '/decision-cards')
      or p_key like '/sites?%' or p_key like '/decision-cards?%';
$$;

drop policy if exists member_reads_mirror on public.fw_mirror;
create policy member_reads_mirror on public.fw_mirror for select to authenticated
  using (public.fw_can_see(account_id, flow_key)
         and (public.fw_features(account_id) = 'full' or public.fw_site_only_reads(key)));

-- The business list says which features each one has, so the screens show only what it may use.
drop function if exists public.fw_my_accounts();
create or replace function public.fw_my_accounts()
returns table (id uuid, name text, role text, flows text[], features text)
language sql stable security definer set search_path = '' as $$
  select a.id, a.name, m.role, m.flows, a.features
    from public.fw_members m join public.fw_accounts a on a.id = m.account_id
   where m.user_id = public.fw_uid()
   order by a.created_at;
$$;
revoke all on function public.fw_my_accounts() from public, anon;
grant execute on function public.fw_my_accounts() to authenticated;

-- The three small checks above are part of the read rule, so a signed-in person must be able to run them.
revoke all on function public.fw_features(uuid), public.fw_site_only_allows(text), public.fw_site_only_reads(text)
  from public, anon;
grant execute on function public.fw_features(uuid), public.fw_site_only_allows(text), public.fw_site_only_reads(text)
  to authenticated;

-- 0009 and 0010 check the role themselves, not through fw_can, so they get the feature set here: a
-- site-only business cannot make, rotate, pause or revoke a Frequency link, or read links, funnel events
-- or build requests.
create or replace function public.fw_link_admin(p_account uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.fw_features(p_account) <> 'full'
     or coalesce(public.fw_role(p_account), '') not in ('owner', 'admin') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
end;
$$;

drop policy if exists member_reads_frequency_link on public.fw_frequency_links;
create policy member_reads_frequency_link on public.fw_frequency_links for select to authenticated
  using (public.fw_role(account_id) is not null and public.fw_features(account_id) = 'full');
drop policy if exists member_reads_plugin_events on public.fw_plugin_events;
create policy member_reads_plugin_events on public.fw_plugin_events for select to authenticated
  using (public.fw_role(account_id) is not null and public.fw_features(account_id) = 'full');
drop policy if exists member_reads_build_requests on public.fw_build_requests;
create policy member_reads_build_requests on public.fw_build_requests for select to authenticated
  using (public.fw_role(account_id) is not null and public.fw_features(account_id) = 'full');

-- Only the people who run this site may set a business's features.
create or replace function public.fw_set_account_features(p_account uuid, p_features text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if public.fw_uid() is null or not exists (
    select 1 from public.fw_owners o where o.email = lower(coalesce(auth.jwt() ->> 'email', ''))
  ) then
    raise exception 'only the people who run this site can change what a business gets' using errcode = '42501';
  end if;
  if p_features is null or p_features not in ('full', 'site') then
    raise exception 'features must be full or site' using errcode = '22023';
  end if;
  update public.fw_accounts set features = p_features where id = p_account;
  if not found then
    raise exception 'no such business' using errcode = '22023';
  end if;
  -- A business limited to its site keeps its Apps saved but switched off, and its Frequency link paused
  -- (a paused link takes no funnel events). Going back to 'full' switches neither back on by itself.
  if p_features = 'site' then
    update public.fw_account_apps set enabled = false, updated_at = clock_timestamp() where account_id = p_account;
    update public.fw_frequency_links set status = 'paused' where account_id = p_account and status = 'active';
  end if;
end;
$$;
revoke all on function public.fw_set_account_features(uuid, text) from public, anon;
grant execute on function public.fw_set_account_features(uuid, text) to authenticated;

-- Apps cannot be switched on for a site-only business.
create or replace function public.fw_set_account_app(
  p_account_id uuid, p_app_key text, p_enabled boolean
) returns setof public.fw_account_apps
language plpgsql security definer set search_path = '' as $$
begin
  perform fw_apps_private.require_account_writer(p_account_id, true);
  if p_app_key is distinct from 'writers-block' or p_enabled is null then
    raise exception 'Invalid app activation' using errcode = '22023';
  end if;
  -- The row lock makes this wait for a change of features that is in flight, so an App cannot slip on.
  if p_enabled then
    perform 1 from public.fw_accounts a where a.id = p_account_id and a.features = 'full' for share;
    if not found then
      raise exception 'This business has the site workspace only' using errcode = '42501';
    end if;
  end if;
  return query
    insert into public.fw_account_apps (account_id, app_key, enabled)
    values (p_account_id, p_app_key, p_enabled)
    on conflict (account_id, app_key) do update
      set enabled = excluded.enabled, updated_at = clock_timestamp()
    returning *;
end;
$$;
