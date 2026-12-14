-- Automatic reminders: the bridge prepares chase emails that wait for the owner's one-tap approval.
-- 1. meta holds who the email is for and which items it covers, so the app can show it and avoid duplicates.
-- 2. 'cancelled' lets the owner discard a prepared email instead of approving it (nothing is deleted).
-- Existing rows are untouched.
alter table email_outbox
  add column meta jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object');

alter table email_outbox drop constraint email_outbox_status_check;
alter table email_outbox add constraint email_outbox_status_check
  check (status in ('draft', 'approved', 'sent', 'failed', 'cancelled'));

-- Added next to the existing update policies (policies combine with OR): a draft may only be moved to 'cancelled'.
create policy email_outbox_cancel on email_outbox for update to authenticated
  using (tenant_id in (select auth_tenant_ids()) and status = 'draft')
  with check (tenant_id in (select auth_tenant_ids()) and status = 'cancelled');
