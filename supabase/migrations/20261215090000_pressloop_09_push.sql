-- Web push: one subscription row per device, and a queue of notifications the push-dispatch Edge Function sends.
-- Additive only. Nothing here deletes or rewrites existing rows, and no row is ever deleted: a lost device is marked revoked_at.

create table push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  -- first 8 characters of the VAPID public key; a mismatch makes the app resubscribe after a key rotation
  vapid_key_id text not null,
  platform text check (platform in ('android', 'ios', 'desktop', 'other')),
  user_agent text,
  -- per-device switches, for example {"delay": false}. A missing type means on.
  prefs jsonb not null default '{}'::jsonb check (jsonb_typeof(prefs) = 'object'),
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
  title text not null,
  body text not null,
  url text not null default '/#today' check (left(url, 1) = '/' and left(url, 2) <> '//'),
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

grant select, insert, update on push_subscriptions to authenticated;
grant select on notifications to authenticated;
grant select, insert, update, delete on push_subscriptions, notifications to service_role;
revoke all on push_subscriptions, notifications from anon;

-- Takes up to p_limit unsent notifications for sending. Rows claimed in the last 5 minutes are skipped, so two
-- overlapping runs never send the same notification twice. A row is tried at most 3 times.
create function claim_notifications(p_limit int)
returns setof notifications
language sql
security invoker
set search_path = ''
as $$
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
$$;
revoke all on function claim_notifications(int) from public, anon, authenticated;
grant execute on function claim_notifications(int) to service_role;
