create trigger customers_touch before update on customers for each row execute function set_updated_at();
create trigger vendors_touch before update on vendors for each row execute function set_updated_at();
create trigger items_touch before update on items for each row execute function set_updated_at();
create trigger purchase_orders_touch before update on purchase_orders for each row execute function set_updated_at();
create trigger po_items_touch before update on po_items for each row execute function set_updated_at();

create function forbid_tenant_change() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.tenant_id is distinct from old.tenant_id then raise exception 'tenant_id is immutable'; end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array[
    'customers', 'vendors', 'items', 'purchase_orders', 'po_items', 'quote_requests',
    'quotes', 'item_steps', 'delivery_changes', 'email_outbox', 'email_inbox', 'audit_log'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I for select to authenticated using (tenant_id in (select auth_tenant_ids()))', t || '_select', t);
    if t not in ('email_outbox', 'audit_log') then
      execute format('create policy %I on %I for insert to authenticated with check (tenant_id in (select auth_tenant_ids()))', t || '_insert', t);
      execute format('create policy %I on %I for update to authenticated using (tenant_id in (select auth_tenant_ids())) with check (tenant_id in (select auth_tenant_ids()))', t || '_update', t);
    end if;
    if t <> 'audit_log' then
      execute format('create trigger %I before update of tenant_id on %I for each row execute function forbid_tenant_change()', t || '_tenant_lock', t);
    end if;
  end loop;
end $$;

create policy email_outbox_insert on email_outbox for insert to authenticated
  with check (tenant_id in (select auth_tenant_ids()) and status = 'draft');
create policy email_outbox_update on email_outbox for update to authenticated
  using (tenant_id in (select auth_tenant_ids()) and status in ('draft', 'approved'))
  with check (tenant_id in (select auth_tenant_ids()) and status in ('draft', 'approved')
    and (status = 'draft' or exists (select 1 from tenant_members m
      where m.tenant_id = email_outbox.tenant_id and m.user_id = (select auth.uid()) and m.role = 'owner')));
create policy audit_log_insert on audit_log for insert to authenticated
  with check (tenant_id in (select auth_tenant_ids()) and actor = (select auth.uid()));

alter table tenants enable row level security;
alter table tenants force row level security;
create policy tenants_select on tenants for select to authenticated
  using (id in (select auth_tenant_ids()));
alter table tenant_members enable row level security;
alter table tenant_members force row level security;
create policy tenant_members_select on tenant_members for select to authenticated
  using (user_id = (select auth.uid()));

revoke all on all tables in schema public from anon;
revoke delete, truncate on all tables in schema public from authenticated;
revoke insert, update on tenants, tenant_members from authenticated;
alter default privileges in schema public revoke all on tables from anon;

insert into storage.buckets (id, name, public) values ('pressloop', 'pressloop', false)
  on conflict (id) do nothing;
create policy pressloop_files_select on storage.objects for select to authenticated
  using (bucket_id = 'pressloop' and (storage.foldername(name))[1] in (select t::text from auth_tenant_ids() t));
create policy pressloop_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'pressloop' and (storage.foldername(name))[1] in (select t::text from auth_tenant_ids() t));

insert into tenants (key, name) values ('demo', 'Demo Print and Pack Pvt Ltd')
  on conflict (key) do nothing;
