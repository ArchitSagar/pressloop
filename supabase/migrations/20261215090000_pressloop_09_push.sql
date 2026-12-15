-- Web push: one subscription row per device, and a queue of notifications the push-dispatch Edge Function sends.
-- Additive only. Nothing here deletes or rewrites existing rows, and no row is ever deleted: a lost device is marked revoked_at.

create table push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  -- The server posts to this address, so it must be a real push service. Without the check any signed-in user could point
  -- the Edge Function at an internal or arbitrary host. Keep in step with isAllowedPushEndpoint in packages/core/src/push.ts.
  endpoint text not null
    constraint push_subscriptions_endpoint_ck check (
      length(endpoint) <= 2048
      and endpoint ~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*(push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com))/[A-Za-z0-9._~%/:@+=&?#,-]*$'),
  p256dh text not null constraint push_subscriptions_p256dh_ck check (p256dh ~ '^[A-Za-z0-9_-]{16,128}$'),
  auth text not null constraint push_subscriptions_auth_ck check (auth ~ '^[A-Za-z0-9_-]{8,64}$'),
  -- first 8 characters of the VAPID public key; a mismatch makes the app resubscribe after a key rotation
  vapid_key_id text not null check (length(vapid_key_id) <= 16),
  platform text check (platform in ('android', 'ios', 'desktop', 'other')),
  user_agent text check (length(user_agent) <= 300),
  -- per-device switches, for example {"delay": false}. A missing type means on.
  prefs jsonb not null default '{}'::jsonb check (jsonb_typeof(prefs) = 'object' and length(prefs::text) <= 1000),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  last_ok_at timestamptz,
  fail_count int not null default 0,
  revoked_at timestamptz,
  unique (tenant_id, endpoint)
);
create index push_subscriptions_user_idx on push_subscriptions (tenant_id, user_id) where revoked_at is null;

create table notifications (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  kind text not null check (kind in ('new_po', 'vendor_reply', 'vendor_step', 'delay', 'reminder_ready', 'draft_attention', 'test')),
  -- idempotency key chosen by the writer, for example 'po:<gmail_message_id>'. A repeat insert is ignored.
  dedupe_key text not null,
  title text not null check (length(title) <= 200),
  body text not null check (length(body) <= 1000),
  -- A path on this site and nothing else: no scheme, no "//", no backslash, no whitespace. Same rule as safeUrl in push.ts.
  url text not null default '/#today' check (length(url) <= 200 and url ~ '^/[A-Za-z0-9#?=&_./-]*$' and url !~ '^//'),
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  attempts int not null default 0,
  push_error text,
  unique (tenant_id, dedupe_key)
);
create index notifications_pending_idx on notifications (tenant_id, created_at) where sent_at is null;

alter table push_subscriptions enable row level security;
alter table push_subscriptions force row level security;
alter table notifications enable row level security;
alter table notifications force row level security;

-- Each person manages only their own devices, inside their own business.
create policy push_subscriptions_select on push_subscriptions for select to authenticated
  using (tenant_id in (select auth_tenant_ids()) and user_id = (select auth.uid()));
create policy push_subscriptions_insert on push_subscriptions for insert to authenticated
  with check (tenant_id in (select auth_tenant_ids()) and user_id = (select auth.uid()));
create policy push_subscriptions_update on push_subscriptions for update to authenticated
  using (tenant_id in (select auth_tenant_ids()) and user_id = (select auth.uid()))
  with check (tenant_id in (select auth_tenant_ids()) and user_id = (select auth.uid()));

-- Members can read their business's notifications. Only the bridge and the Edge Function (service_role) write them.
create policy notifications_select on notifications for select to authenticated
  using (tenant_id in (select auth_tenant_ids()));

create trigger push_subscriptions_tenant_lock before update of tenant_id on push_subscriptions for each row execute function forbid_tenant_change();
create trigger notifications_tenant_lock before update of tenant_id on notifications for each row execute function forbid_tenant_change();

-- A person may change only what the app edits. Delivery bookkeeping (last_ok_at, fail_count) belongs to the Edge Function.
-- tenant_id and user_id are listed because the app saves with an upsert; the policy and forbid_tenant_change pin them.
revoke all on push_subscriptions, notifications from authenticated;
grant select, insert on push_subscriptions to authenticated;
grant update (tenant_id, user_id, endpoint, p256dh, auth, vapid_key_id, platform, user_agent, prefs, last_seen_at, revoked_at)
  on push_subscriptions to authenticated;
-- push_error is delivery plumbing and stays out of members' sight.
grant select (id, tenant_id, kind, dedupe_key, title, body, url, created_at, sent_at) on notifications to authenticated;
grant select, insert, update, delete on push_subscriptions, notifications to service_role;
revoke all on push_subscriptions, notifications from anon;

-- Takes up to p_limit unsent notifications for sending. Rows claimed in the last 5 minutes are skipped, so two
-- overlapping runs never send the same notification twice. A row is tried at most 3 times; after that it is closed
-- with push_error 'gave_up' so it leaves the queue instead of sitting there for ever.
create function claim_notifications(p_limit int)
returns setof notifications
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.notifications n
     set sent_at = now(), push_error = 'gave_up'
   where n.sent_at is null
     and n.attempts >= 3
     and (n.claimed_at is null or n.claimed_at < now() - interval '5 minutes');

  return query
  update public.notifications n
     set claimed_at = now(), attempts = n.attempts + 1
   where n.id in (
     select id from public.notifications
      where sent_at is null
        and attempts < 3
        and (claimed_at is null or claimed_at < now() - interval '5 minutes')
      order by created_at
      limit greatest(1, least(p_limit, 100))
      for update skip locked)
  returning n.*;
end $$;
revoke all on function claim_notifications(int) from public, anon, authenticated;
grant execute on function claim_notifications(int) to service_role;

-- Devices to notify: live subscriptions of people who are still members of the business. A person removed from a
-- business stops receiving its alerts even if their device row is still there.
create function push_targets_for_tenants(p_tenant_ids uuid[])
returns table (id uuid, tenant_id uuid, user_id uuid, endpoint text, p256dh text, auth text, prefs jsonb, revoked_at timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select s.id, s.tenant_id, s.user_id, s.endpoint, s.p256dh, s.auth, s.prefs, s.revoked_at
    from public.push_subscriptions s
    join public.tenant_members m on m.tenant_id = s.tenant_id and m.user_id = s.user_id
   where s.tenant_id = any (p_tenant_ids) and s.revoked_at is null;
$$;

create function push_targets_for_user(p_user_id uuid)
returns table (id uuid, tenant_id uuid, user_id uuid, endpoint text, p256dh text, auth text, prefs jsonb, revoked_at timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select s.id, s.tenant_id, s.user_id, s.endpoint, s.p256dh, s.auth, s.prefs, s.revoked_at
    from public.push_subscriptions s
    join public.tenant_members m on m.tenant_id = s.tenant_id and m.user_id = s.user_id
   where s.user_id = p_user_id and s.revoked_at is null;
$$;
revoke all on function push_targets_for_tenants(uuid[]), push_targets_for_user(uuid) from public, anon, authenticated;
grant execute on function push_targets_for_tenants(uuid[]), push_targets_for_user(uuid) to service_role;

-- When someone is removed from a business, their devices stop for that business at once. The row is kept (revoked_at),
-- never deleted, and the join above already ignores it; this keeps the data honest too.
create function revoke_push_on_member_removed() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.push_subscriptions set revoked_at = now()
   where tenant_id = old.tenant_id and user_id = old.user_id and revoked_at is null;
  return old;
end $$;
revoke all on function revoke_push_on_member_removed() from public, anon, authenticated;
create trigger tenant_members_revoke_push after delete on tenant_members
  for each row execute function revoke_push_on_member_removed();
