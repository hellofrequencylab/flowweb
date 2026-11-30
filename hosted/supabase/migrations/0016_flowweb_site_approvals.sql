-- FlowWeb hosted, migration 0016 (row FW-C-182): the client side of safe workspaces on flowweb.app.
--
-- People in a business ask for site changes from the site: make my playground, reset it, propose its
-- changes, comment on a proposal, ask for a change in plain words. Those are ordinary queued requests
-- (fw_requests) the relay applies.
-- Making a proposal live, or putting an earlier release back, is different: it needs an approval, and
-- contracts-core/core-policy.yaml (approvals.remote) says what a flowweb.app approval must be. This
-- file is where that rule is enforced, in the database, so a browser cannot talk its way around it:
--   * only an owner or admin of the business (never a helper, a viewer or a one-flow member);
--   * a second factor (authenticator code or passkey) verified by the auth server in the last five
--     minutes, and each verification pays for one approval only;
--   * bound to the site, copy and content hash the Owner's machine last reported (read here from
--     fw_mirror, never taken from the caller);
--   * the checks passed and the proposal is still open;
--   * never by the person who proposed it;
--   * one live approval per exact content, good for 60 minutes.
-- A plain fw_request can never queue site.publish or site.undo; only fw_site_approve can.
-- The Owner's machine checks the approval again before anything goes live. Safe to run twice.

alter table public.fw_requests drop constraint if exists fw_requests_kind_check;
alter table public.fw_requests add constraint fw_requests_kind_check
  check (kind in (
    'draft.edit', 'draft.reject', 'draft.rewrite', 'draft.mark', 'draft.approve',
    'flow.enable', 'flow.disable', 'flow.run', 'flow.dial', 'flow.block',
    'flow.schedule', 'flow.intensity', 'flow.ai',
    'flow.edit', 'flow.archive', 'flow.restore', 'flow.copy',
    'project.brief', 'project.labels',
    'connection.email',
    'supervisor.pause', 'supervisor.resume',
    'hunt.save', 'hunt.run', 'hunt.remove',
    'links.funnels',
    'team.edit',
    'email-queue.stage',
    'site.playground', 'site.reset', 'site.propose', 'site.comment', 'site.ask', 'site.publish', 'site.undo'
  ));

-- Same table as 0014, plus the three site actions.
create or replace function public.fw_can(p_account uuid, p_action text, p_flow text default null) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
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

-- 'site_approval' is not an action fw_can knows, so fw_request refuses site.publish and site.undo.
create or replace function public.fw_action_of_kind(p_kind text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_kind = 'email-queue.stage' then 'email_queue'
    when p_kind in ('site.publish', 'site.undo') then 'site_approval'
    when p_kind = 'site.comment' then 'site_comment'
    when p_kind like 'site.%' then 'site_propose'
    when p_kind like 'draft.%' then 'drafts'
    else 'control'
  end;
$$;

create table if not exists public.fw_site_approvals (
  id uuid primary key,
  account_id uuid not null references public.fw_accounts (id) on delete cascade,
  site_id text not null,
  action text not null check (action in ('publish', 'undo')),
  target_id text not null,
  copy_id text not null,
  content_hash text not null,
  approver uuid not null,
  approver_email text not null,
  approver_role text not null check (approver_role in ('owner', 'admin')),
  method text not null check (method in ('totp', 'passkey')),
  step_up_at timestamptz not null,
  approved_at timestamptz not null default now(),
  expires_at timestamptz not null,
  request_id uuid not null,
  unique (approver, step_up_at)
);
create index if not exists fw_site_approvals_target
  on public.fw_site_approvals (account_id, site_id, action, copy_id, content_hash, expires_at);

alter table public.fw_site_approvals enable row level security;
revoke all on public.fw_site_approvals from anon, authenticated;
grant select on public.fw_site_approvals to authenticated;
drop policy if exists members_read_site_approvals on public.fw_site_approvals;
create policy members_read_site_approvals on public.fw_site_approvals for select to authenticated
  using (public.fw_can(account_id, 'site_comment'));

-- Approve making a proposal live (p_action 'publish', p_target the proposal id) or putting a release
-- back (p_action 'undo', p_target the release id). Answers the id of the queued request.
-- Refusals: 42501 not your role, FW2FA second factor missing, stale or already spent, FWNOT nothing
-- by that name in the last report from the machine, FWCHK not ready to go live, FWSLF your own
-- proposal, FWUSE already approved.
create or replace function public.fw_site_approve(p_account uuid, p_site text, p_action text, p_target text)
returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := public.fw_uid();
  mail text := lower(coalesce(auth.jwt() ->> 'email', ''));
  amr jsonb := case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end;
  factor jsonb;
  step_at timestamptz;
  site jsonb;
  t jsonb;
  aid uuid := gen_random_uuid();
  rid uuid;
  approval jsonb;
begin
  if me is null or mail = '' or not public.fw_can(p_account, 'site_publish') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_action not in ('publish', 'undo') or p_site !~ '^[A-Za-z0-9_-]{1,100}$'
     or p_target !~ '^[A-Za-z0-9_-]{1,100}$' then
    raise exception 'unknown site, action or target' using errcode = '22023';
  end if;

  select e into factor from jsonb_array_elements(amr) e
   where e ->> 'method' in ('totp', 'webauthn', 'mfa/webauthn') and (e ->> 'timestamp') ~ '^[0-9]+$'
   order by (e ->> 'timestamp')::bigint desc limit 1;
  step_at := to_timestamp((factor ->> 'timestamp')::bigint);
  if coalesce(auth.jwt() ->> 'aal', '') <> 'aal2' or step_at is null
     or step_at < now() - interval '5 minutes' or step_at > now() + interval '1 minute' then
    raise exception 'a fresh second factor is needed' using errcode = 'FW2FA';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_account::text || '/' || p_site, 0));
  select s into site
    from public.fw_mirror m, jsonb_array_elements(m.envelope -> 'data') s
   where m.account_id = p_account and m.key = '/sites' and m.synced_at > now() - interval '15 minutes'
     and jsonb_typeof(m.envelope -> 'data') = 'array' and s ->> 'id' = p_site;
  select x into t
    from jsonb_array_elements(coalesce(site -> (case p_action when 'publish' then 'proposals' else 'releases' end), '[]'::jsonb)) x
   where x ->> 'id' = p_target;
  if t is null then
    raise exception 'not in the last report from the machine' using errcode = 'FWNOT';
  end if;
  if coalesce(t ->> 'copy_id', '') = '' or coalesce(t ->> 'content_hash', '') = ''
     or (p_action = 'publish' and (t ->> 'status' is distinct from 'open' or t ->> 'checks' is distinct from 'passed'))
     or (p_action = 'undo' and coalesce((t ->> 'current')::boolean, false)) then
    raise exception 'not ready to go live' using errcode = 'FWCHK';
  end if;
  if p_action = 'publish' and lower(coalesce(t ->> 'proposed_by', '')) = mail then
    raise exception 'you proposed this change' using errcode = 'FWSLF';
  end if;
  if exists (select 1 from public.fw_site_approvals a
              where a.account_id = p_account and a.site_id = p_site and a.action = p_action
                and a.copy_id = t ->> 'copy_id' and a.content_hash = t ->> 'content_hash'
                and a.expires_at > now()) then
    raise exception 'already approved' using errcode = 'FWUSE';
  end if;

  approval := jsonb_build_object(
    'id', aid, 'surface', 'flowweb.app', 'action', p_action, 'site_id', p_site,
    'copy_id', t ->> 'copy_id', 'content_hash', t ->> 'content_hash',
    'approver', mail, 'approver_role', public.fw_role(p_account),
    'method', case factor ->> 'method' when 'totp' then 'totp' else 'passkey' end,
    'step_up_at', step_at, 'approved_at', now(), 'expires_at', now() + interval '60 minutes');
  insert into public.fw_requests (account_id, kind, flow, draft_id, payload, created_by)
  values (p_account, 'site.' || p_action, 'all', p_site, jsonb_build_object('target', p_target, 'approval', approval), mail)
  returning id into rid;
  begin
    insert into public.fw_site_approvals (id, account_id, site_id, action, target_id, copy_id, content_hash,
      approver, approver_email, approver_role, method, step_up_at, expires_at, request_id)
    values (aid, p_account, p_site, p_action, p_target, t ->> 'copy_id', t ->> 'content_hash',
      me, mail, approval ->> 'approver_role', approval ->> 'method', step_at, now() + interval '60 minutes', rid);
  exception when unique_violation then
    raise exception 'that second factor already paid for an approval' using errcode = 'FW2FA';
  end;
  return rid;
end;
$$;

revoke all on function public.fw_site_approve(uuid, text, text, text) from public, anon;
grant execute on function public.fw_site_approve(uuid, text, text, text) to authenticated;
