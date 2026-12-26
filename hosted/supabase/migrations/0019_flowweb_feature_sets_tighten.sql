-- FlowWeb hosted, migration 0019 (row FW-C-245, after review): close two gaps 0018 left.
--
-- 1. Writers Block checked only that the App was switched on. 0018 switches Apps off when a business is
--    limited through fw_set_account_features, but a business limited by hand in the SQL editor kept its
--    Apps on, and its people could still write Writers Block projects straight through the database.
--    Now the App also needs a 'full' business, whichever way it was limited.
-- 2. A site-only business could still read its old flow requests (drafts, email queue, team edits).
--    Now it reads only its site.* requests.
-- 'full' businesses behave exactly as before. Safe to run twice.

create or replace function fw_apps_private.require_writers_block_enabled(p_account_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform fw_apps_private.require_account_writer(p_account_id, false);
  if public.fw_features(p_account_id) <> 'full' then
    raise exception 'Writers Block is disabled' using errcode = 'PT403';
  end if;
  perform 1 from public.fw_account_apps a
   where a.account_id = p_account_id and a.app_key = 'writers-block' and a.enabled
   for share;
  if not found then
    raise exception 'Writers Block is disabled' using errcode = 'PT403';
  end if;
end;
$$;

drop policy if exists member_reads_requests on public.fw_requests;
create policy member_reads_requests on public.fw_requests for select to authenticated
  using (public.fw_can_see(account_id, nullif(flow, 'all'))
         and (public.fw_features(account_id) = 'full' or kind like 'site.%'));
