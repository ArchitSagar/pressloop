-- Hardening from schema review: missing FKs, immutable tenant_id, owner-only email approval,
-- tighter grants, safer helper functions, tenant-scoped storage.

alter table quote_requests add constraint quote_requests_outbox_fk
  foreign key (tenant_id, outbox_id) references email_outbox (tenant_id, id);
alter table quotes add constraint quotes_inbox_fk
  foreign key (tenant_id, inbox_id) references email_inbox (tenant_id, id);
create index quote_requests_outbox_idx on quote_requests (tenant_id, outbox_id) where outbox_id is not null;
create index quotes_inbox_idx on quotes (tenant_id, inbox_id) where inbox_id is not null;

create function forbid_tenant_change() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.tenant_id is distinct from old.tenant_id then raise exception 'tenant_id is immutable'; end if;
  return new;
end $$;
do $$ declare t text; begin
  foreach t in array array['customers','vendors','items','purchase_orders','po_items','quote_requests',
    'quotes','item_steps','delivery_changes','email_outbox','email_inbox'] loop
    execute format('create trigger %I before update of tenant_id on %I for each row execute function forbid_tenant_change()', t || '_tenant_lock', t);
  end loop;
end $$;

-- Emails: app can only create drafts; only an owner can approve; sent/failed rows are locked.
drop policy email_outbox_insert on email_outbox;
drop policy email_outbox_update on email_outbox;
create policy email_outbox_insert on email_outbox for insert to authenticated
  with check (tenant_id in (select auth_tenant_ids()) and status = 'draft');
create policy email_outbox_update on email_outbox for update to authenticated
  using (tenant_id in (select auth_tenant_ids()) and status in ('draft', 'approved'))
  with check (tenant_id in (select auth_tenant_ids()) and status in ('draft', 'approved')
    and (status = 'draft' or exists (select 1 from tenant_members m
      where m.tenant_id = email_outbox.tenant_id and m.user_id = (select auth.uid()) and m.role = 'owner')));

drop policy audit_log_insert on audit_log;
create policy audit_log_insert on audit_log for insert to authenticated
  with check (tenant_id in (select auth_tenant_ids()) and actor = (select auth.uid()));

-- Grants: second layer under RLS. The service role (Gmail bridge) bypasses RLS and must set tenant_id itself.
revoke all on all tables in schema public from anon;
revoke delete, truncate on all tables in schema public from authenticated;
revoke insert, update on tenants, tenant_members from authenticated;
alter default privileges in schema public revoke all on tables from anon;

create or replace function auth_tenant_ids() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select tenant_id from public.tenant_members where user_id = (select auth.uid())
$$;
revoke all on function auth_tenant_ids() from public, anon;
grant execute on function auth_tenant_ids() to authenticated;
alter function set_updated_at() set search_path = '';

-- Storage: files live under <tenant_id>/... in the 'pressloop' bucket.
create policy pressloop_files_select on storage.objects for select to authenticated
  using (bucket_id = 'pressloop' and (storage.foldername(name))[1] in (select t::text from auth_tenant_ids() t));
create policy pressloop_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'pressloop' and (storage.foldername(name))[1] in (select t::text from auth_tenant_ids() t));

alter table po_items
  add constraint po_items_sr_ck check (sr_no > 0),
  add constraint po_items_dispatch_ck check ((stage = 'dispatched') = (dispatched_on is not null)),
  add constraint po_items_award_by_ck check (award_decided_by is null or award_decided_by in
    ('lowest-rate', 'fewest-open-items', 'least-delay', 'manual', 'usual-vendor', 'slab')),
  add constraint po_items_vendor_ck check (stage not in ('awarded', 'in_production', 'dispatched') or assigned_vendor_id is not null);
alter table email_outbox add constraint email_outbox_sent_ck check (status <> 'sent' or sent_at is not null);
alter table item_steps add constraint item_steps_by_ck check (done_by is null or done_by in ('owner', 'vendor-portal', 'email'));
alter table vendors add constraint vendors_slabs_ck check (slabs is null or jsonb_typeof(slabs) = 'array');
