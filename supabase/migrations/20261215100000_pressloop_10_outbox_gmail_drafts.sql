-- Emails kept as real Gmail drafts (design: docs/design/pwa-push-drafts.md, part B1).
-- Additive: existing rows stay delivery_mode 'direct' and keep their old rules. Nothing is deleted.

alter table email_outbox
  add column delivery_mode text not null default 'direct' check (delivery_mode in ('direct', 'gmail_draft')),
  add column gmail_draft_id text,
  add column gmail_thread_id text,
  add column gmail_message_id text,
  -- sha256 of to|subject|body as read back from Gmail, so a Gmail-side edit is noticed
  add column gmail_hash text,
  add column app_rev int not null default 0,
  add column synced_rev int not null default 0,
  add column gmail_synced_at timestamptz,
  add column claimed_at timestamptz,
  add column send_requested_at timestamptz,
  add column attempts int not null default 0,
  add column sent_via text check (sent_via in ('legacy', 'bridge', 'gmail_detected', 'gmail_manual')),
  -- the app's version when Gmail was edited too: {to, subject, body_html, at}. Send is blocked while it is set.
  add column conflict jsonb check (conflict is null or jsonb_typeof(conflict) = 'object');

alter table email_outbox drop constraint email_outbox_status_check;
alter table email_outbox add constraint email_outbox_status_check
  check (status in ('draft', 'approved', 'sent', 'failed', 'cancelled', 'draft_requested', 'gmail_draft', 'send_requested', 'draft_missing'));
alter table email_outbox add constraint email_outbox_mode_status_ck
  check (delivery_mode = 'gmail_draft' or status in ('draft', 'approved', 'sent', 'failed', 'cancelled'));

create unique index email_outbox_gmail_draft_uq on email_outbox (tenant_id, gmail_draft_id) where gmail_draft_id is not null;
create index email_outbox_gmail_open_idx on email_outbox (tenant_id, status)
  where delivery_mode = 'gmail_draft' and status in ('draft_requested', 'gmail_draft', 'send_requested', 'draft_missing');

-- Signed-in users may change only these columns. Everything the bridge owns (gmail_*, revisions, attempts) is out of reach.
revoke update on email_outbox from authenticated;
grant update (status, to_email, subject, body_html, approved_at, sent_at, sent_via, send_requested_at, conflict, meta) on email_outbox to authenticated;

-- Rows are created by the owner in 'draft_requested', or as 'draft' like before (policies combine with OR).
create policy email_outbox_gmail_insert on email_outbox for insert to authenticated
  with check (tenant_id in (select auth_tenant_ids()) and delivery_mode = 'gmail_draft' and status = 'draft_requested'
    and exists (select 1 from tenant_members m where m.tenant_id = email_outbox.tenant_id and m.user_id = (select auth.uid()) and m.role = 'owner'));

create policy email_outbox_gmail_update on email_outbox for update to authenticated
  using (tenant_id in (select auth_tenant_ids()) and delivery_mode = 'gmail_draft'
    and status in ('draft_requested', 'gmail_draft', 'send_requested', 'draft_missing'))
  with check (tenant_id in (select auth_tenant_ids()) and delivery_mode = 'gmail_draft'
    and status in ('draft_requested', 'gmail_draft', 'send_requested', 'draft_missing', 'sent', 'cancelled'));

-- Row level security cannot see the old row, so the allowed moves live here. The bridge (service role, no auth.uid()) is not limited.
create function email_outbox_transition_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  owner boolean;
  content_changed boolean;
begin
  if uid is null then return new; end if;

  if tg_op = 'INSERT' then
    if new.delivery_mode = 'gmail_draft' then
      new.gmail_draft_id := null; new.gmail_thread_id := null; new.gmail_message_id := null; new.gmail_hash := null;
      new.app_rev := 0; new.synced_rev := 0; new.attempts := 0; new.claimed_at := null; new.conflict := null;
      new.sent_via := null; new.send_requested_at := null; new.gmail_synced_at := null;
    end if;
    return new;
  end if;

  if new.delivery_mode is distinct from old.delivery_mode then raise exception 'delivery_mode cannot change'; end if;
  if old.delivery_mode = 'direct' then return new; end if;

  select exists (select 1 from public.tenant_members m where m.tenant_id = old.tenant_id and m.user_id = uid and m.role = 'owner') into owner;
  content_changed := new.to_email is distinct from old.to_email or new.subject is distinct from old.subject or new.body_html is distinct from old.body_html;

  if new.status = old.status then
    if content_changed then
      if old.status not in ('draft_requested', 'gmail_draft') then raise exception 'This email can no longer be edited'; end if;
      new.app_rev := old.app_rev + 1;
    end if;
    if new.conflict is not null and new.conflict is distinct from old.conflict then raise exception 'conflict is set by the bridge'; end if;
    return new;
  end if;

  if content_changed then raise exception 'Change the text and the status in separate steps'; end if;
  if not owner then raise exception 'Only the owner can do this'; end if;

  if old.status = 'gmail_draft' and new.status = 'send_requested' then
    if old.conflict is not null then raise exception 'Resolve the edit conflict before sending'; end if;
    new.send_requested_at := now();
  elsif old.status = 'send_requested' and new.status = 'gmail_draft' then
    new.send_requested_at := null;
  elsif old.status in ('gmail_draft', 'send_requested', 'draft_missing') and new.status = 'sent' then
    if new.sent_via is distinct from 'gmail_manual' or new.sent_at is null then raise exception 'Mark as sent needs sent_via gmail_manual and a time'; end if;
  elsif old.status = 'draft_missing' and new.status = 'draft_requested' then
    new.gmail_draft_id := null; new.gmail_thread_id := null; new.gmail_message_id := null; new.gmail_hash := null;
    new.attempts := 0; new.claimed_at := null; new.conflict := null; new.error := null; new.synced_rev := new.app_rev;
  elsif old.status in ('draft_requested', 'gmail_draft', 'draft_missing') and new.status = 'cancelled' then
    null;
  else
    raise exception 'Move from % to % is not allowed', old.status, new.status;
  end if;
  return new;
end $$;
revoke all on function email_outbox_transition_guard() from public, anon, authenticated;

create trigger email_outbox_transition_guard before insert or update on email_outbox
  for each row execute function email_outbox_transition_guard();
