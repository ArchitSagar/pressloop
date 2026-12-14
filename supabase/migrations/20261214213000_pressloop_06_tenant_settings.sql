-- Per-business settings the owner edits in the app: reminder rules, customer email, email subjects, production step names.
-- One row per tenant. Same tenant isolation as every other table. Nothing here deletes or rewrites existing rows.
create table tenant_settings (
  tenant_id uuid primary key references tenants(id) on delete cascade,
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  updated_by uuid,
  updated_at timestamptz not null default now()
);

alter table tenant_settings enable row level security;
alter table tenant_settings force row level security;

create policy tenant_settings_select on tenant_settings for select to authenticated
  using (tenant_id in (select auth_tenant_ids()));
create policy tenant_settings_insert on tenant_settings for insert to authenticated
  with check (tenant_id in (select auth_tenant_ids()));
create policy tenant_settings_update on tenant_settings for update to authenticated
  using (tenant_id in (select auth_tenant_ids()))
  with check (tenant_id in (select auth_tenant_ids()));

create trigger tenant_settings_touch before update on tenant_settings for each row execute function set_updated_at();
create trigger tenant_settings_tenant_lock before update of tenant_id on tenant_settings for each row execute function forbid_tenant_change();

grant select, insert, update on tenant_settings to authenticated;
grant select, insert, update on tenant_settings to service_role;
revoke all on tenant_settings from anon;
