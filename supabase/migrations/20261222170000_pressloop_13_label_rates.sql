-- Fixed label rates (design: docs/design/label-fixed-rates.md). Additive: nothing is deleted or rewritten.

-- One row per saved card. The newest one is in use, the older ones stay as history. Rates are confidential.
create table rate_cards (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  card jsonb not null check (jsonb_typeof(card) = 'object' and coalesce(jsonb_typeof(card->'rows'), '') = 'array'),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create index rate_cards_latest_idx on rate_cards (tenant_id, created_at desc);

alter table items add column label_paper text;
-- What the customer's card says for this line, kept as it was when the line was priced.
alter table po_items add column card_rate numeric(12, 4) check (card_rate is null or card_rate > 0);
-- The quantity as ordered. qty goes down with part deliveries, so a PO that arrives again is compared with this one.
-- Older rows stay empty: their first quantity is not known for sure.
alter table po_items add column ordered_qty numeric(12, 0);
create function po_items_ordered_qty() returns trigger language plpgsql set search_path = '' as $$
begin
  new.ordered_qty := coalesce(new.ordered_qty, new.qty);
  return new;
end $$;
revoke all on function po_items_ordered_qty() from public, anon, authenticated;
create trigger po_items_ordered_qty before insert on po_items for each row execute function po_items_ordered_qty();
-- Printed in the vendor box of the purchase order PDF.
alter table vendors add column address text, add column gstin text, add column contact_person text;

-- Who else was on the customer's mail, and whether Gmail found the sender to be fake.
alter table email_inbox add column cc text, add column sender_failed boolean not null default false;
-- An email can answer a mail in its own Gmail thread and keep the others in copy.
alter table email_outbox add column cc_emails text, add column reply_to_message_id text;

-- Only the owner changes the settings: they decide who is trusted and what is printed on an order. Restrictive, on top of the existing rules.
create policy tenant_settings_owner_insert on tenant_settings as restrictive for insert to authenticated
  with check (exists (select 1 from tenant_members m where m.tenant_id = tenant_settings.tenant_id and m.user_id = (select auth.uid()) and m.role = 'owner'));
create policy tenant_settings_owner_update on tenant_settings as restrictive for update to authenticated
  using (exists (select 1 from tenant_members m where m.tenant_id = tenant_settings.tenant_id and m.user_id = (select auth.uid()) and m.role = 'owner'));

alter table rate_cards enable row level security;
alter table rate_cards force row level security;
create policy rate_cards_select on rate_cards for select to authenticated
  using (exists (select 1 from tenant_members m where m.tenant_id = rate_cards.tenant_id and m.user_id = (select auth.uid()) and m.role = 'owner'));
create policy rate_cards_insert on rate_cards for insert to authenticated
  with check (created_by = (select auth.uid())
    and exists (select 1 from tenant_members m where m.tenant_id = rate_cards.tenant_id and m.user_id = (select auth.uid()) and m.role = 'owner'));
-- A saved card never changes.
revoke all on rate_cards from anon, authenticated;
grant select, insert on rate_cards to authenticated;
grant select, insert, update, delete on rate_cards to service_role;

-- An email that failed can be sent again or put aside, by the owner only. Gmail drafts keep their own flow.
create policy email_outbox_retry on email_outbox for update to authenticated
  using (status = 'failed' and delivery_mode = 'direct'
    and exists (select 1 from tenant_members m where m.tenant_id = email_outbox.tenant_id and m.user_id = (select auth.uid()) and m.role = 'owner'))
  with check (status in ('approved', 'cancelled')
    and exists (select 1 from tenant_members m where m.tenant_id = email_outbox.tenant_id and m.user_id = (select auth.uid()) and m.role = 'owner'));

-- Only the owner puts files on an email, so an approval never sends a file the owner did not choose.
create function email_outbox_files_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null and new.attachment_paths <> '[]'::jsonb and not exists (
    select 1 from public.tenant_members m where m.tenant_id = new.tenant_id and m.user_id = (select auth.uid()) and m.role = 'owner') then
    raise exception 'Only the owner can attach files';
  end if;
  return new;
end $$;
revoke all on function email_outbox_files_guard() from public, anon, authenticated;
create trigger email_outbox_files_guard before insert or update of attachment_paths on email_outbox for each row execute function email_outbox_files_guard();
