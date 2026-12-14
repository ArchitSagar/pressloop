-- PressLoop core schema. Every table carries tenant_id and has RLS.
-- Deletes are not allowed from the app: rows are archived (archived_at).

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- tenancy
create table tenants (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  name text not null,
  config jsonb not null default '{}'::jsonb,   -- mirrors config/tenants/<key>.json
  created_at timestamptz not null default now()
);

create table tenant_members (
  tenant_id uuid not null references tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'owner' check (role in ('owner', 'staff')),
  created_at timestamptz not null default now(),
  primary key (tenant_id, user_id)
);
create index tenant_members_user_idx on tenant_members (user_id);

-- Tenants the signed-in user belongs to. security definer so the policy lookup
-- itself is not blocked by RLS on tenant_members.
create or replace function auth_tenant_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select tenant_id from tenant_members where user_id = auth.uid()
$$;
revoke all on function auth_tenant_ids() from public;
grant execute on function auth_tenant_ids() to authenticated;

create or replace function set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------------------------------------------------------------- masters
create table customers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  key text not null,
  name text not null,
  parser text not null,                 -- PO parser plug-in key
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, key)
);

create table vendors (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  key text not null,
  name text not null,
  type text not null check (type in ('carton', 'label')),
  email text,
  phone text,
  slabs jsonb,                          -- fixed price slabs (labels): [{upToQty, rate}]
  active boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, key)
);

-- One row per item code. Code changes when artwork changes, so a new code is a new item.
create table items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  customer_id uuid not null,
  code text not null,
  type text not null check (type in ('carton', 'label')),
  description text not null,
  usual_vendor_id uuid,                 -- set only when the owner awards a job
  artwork_status text not null default 'ok' check (artwork_status in ('ok', 'missing', 'requested')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, customer_id, code),
  foreign key (tenant_id, customer_id) references customers (tenant_id, id),
  foreign key (tenant_id, usual_vendor_id) references vendors (tenant_id, id)
);
create index items_customer_idx on items (tenant_id, customer_id);
create index items_usual_vendor_idx on items (tenant_id, usual_vendor_id);

-- ---------------------------------------------------------------- orders
create table purchase_orders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  customer_id uuid not null,
  po_number text not null,
  po_date date,
  source_message_id text,               -- Gmail message id the PDF arrived in
  pdf_path text,                        -- Supabase Storage path
  parse_warnings jsonb not null default '[]'::jsonb,
  status text not null default 'new' check (status in ('new', 'reviewed', 'closed')),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, customer_id, po_number),
  foreign key (tenant_id, customer_id) references customers (tenant_id, id)
);

create table po_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  po_id uuid not null,
  item_id uuid not null,
  sr_no int not null,
  qty numeric(12, 0) not null check (qty > 0),
  po_rate numeric(12, 4) not null check (po_rate >= 0),
  expected_delivery date,               -- current promise (comes from the PO, editable)
  original_delivery date,               -- as printed on the PO
  is_repeat boolean not null default false,
  assigned_vendor_id uuid,
  vendor_rate numeric(12, 4) check (vendor_rate is null or vendor_rate > 0),
  award_decided_by text,                -- lowest-rate | fewest-open-items | least-delay | manual | usual-vendor | slab
  stage text not null default 'new' check (stage in
    ('new', 'quote_pending', 'awarded', 'in_production', 'dispatched', 'cancelled')),
  dispatched_on date,
  remarks text,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, po_id, sr_no),
  foreign key (tenant_id, po_id) references purchase_orders (tenant_id, id),
  foreign key (tenant_id, item_id) references items (tenant_id, id),
  foreign key (tenant_id, assigned_vendor_id) references vendors (tenant_id, id)
);
create index po_items_po_idx on po_items (tenant_id, po_id);
create index po_items_item_idx on po_items (tenant_id, item_id);
create index po_items_vendor_idx on po_items (tenant_id, assigned_vendor_id);
-- open work + due date drives the delayed-items view
create index po_items_open_due_idx on po_items (tenant_id, expected_delivery)
  where dispatched_on is null and archived_at is null;

-- ---------------------------------------------------------------- quoting
create table quote_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  po_id uuid not null,
  vendor_id uuid not null,
  outbox_id uuid,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, po_id, vendor_id),
  foreign key (tenant_id, po_id) references purchase_orders (tenant_id, id),
  foreign key (tenant_id, vendor_id) references vendors (tenant_id, id)
);
create index quote_requests_vendor_idx on quote_requests (tenant_id, vendor_id);

create table quotes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  po_item_id uuid not null,
  vendor_id uuid not null,
  rate numeric(12, 4) not null check (rate > 0),
  source text not null check (source in ('email', 'phone', 'portal', 'slab')),
  inbox_id uuid,                        -- the reply email it was read from
  received_at timestamptz not null default now(),
  superseded_at timestamptz,            -- a newer quote from the same vendor replaces it
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, po_item_id) references po_items (tenant_id, id),
  foreign key (tenant_id, vendor_id) references vendors (tenant_id, id)
);
create index quotes_po_item_idx on quotes (tenant_id, po_item_id);
create index quotes_vendor_idx on quotes (tenant_id, vendor_id);
create unique index quotes_one_live_per_vendor on quotes (tenant_id, po_item_id, vendor_id)
  where superseded_at is null;

-- ---------------------------------------------------------------- production
create table item_steps (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  po_item_id uuid not null,
  step text not null,                   -- names come from tenant config
  done_at timestamptz,
  done_by text,                         -- 'owner' | 'vendor-portal' | 'email'
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, po_item_id, step),
  foreign key (tenant_id, po_item_id) references po_items (tenant_id, id)
);

create table delivery_changes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  po_item_id uuid not null,
  old_date date,
  new_date date not null,
  reason text,                          -- optional
  changed_at timestamptz not null default now(),
  foreign key (tenant_id, po_item_id) references po_items (tenant_id, id)
);
create index delivery_changes_item_idx on delivery_changes (tenant_id, po_item_id);

-- ---------------------------------------------------------------- email bridge
create table email_outbox (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  kind text not null check (kind in ('quote_request', 'purchase_order', 'chase', 'artwork_request', 'other')),
  to_email text not null,
  subject text not null,
  body_html text not null,
  attachment_paths jsonb not null default '[]'::jsonb,
  status text not null default 'draft' check (status in ('draft', 'approved', 'sent', 'failed')),
  error text,
  approved_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create index email_outbox_status_idx on email_outbox (tenant_id, status);

create table email_inbox (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  gmail_message_id text not null,
  thread_id text,
  from_email text,
  subject text,
  body text,
  kind text not null default 'unknown' check (kind in ('po', 'vendor_reply', 'artwork', 'unknown')),
  attachment_paths jsonb not null default '[]'::jsonb,
  processed_at timestamptz,
  received_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, gmail_message_id)
);

create table audit_log (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  actor uuid,
  action text not null,
  entity text not null,
  entity_id uuid,
  detail jsonb,
  at timestamptz not null default now()
);
create index audit_log_tenant_at_idx on audit_log (tenant_id, at desc);

-- ---------------------------------------------------------------- triggers
create trigger customers_touch before update on customers for each row execute function set_updated_at();
create trigger vendors_touch before update on vendors for each row execute function set_updated_at();
create trigger items_touch before update on items for each row execute function set_updated_at();
create trigger purchase_orders_touch before update on purchase_orders for each row execute function set_updated_at();
create trigger po_items_touch before update on po_items for each row execute function set_updated_at();

-- ---------------------------------------------------------------- RLS
-- Same rule everywhere: a row is visible/writable only to members of its tenant.
-- No delete policy exists on purpose; use archived_at.
do $$
declare t text;
begin
  foreach t in array array[
    'customers', 'vendors', 'items', 'purchase_orders', 'po_items', 'quote_requests',
    'quotes', 'item_steps', 'delivery_changes', 'email_outbox', 'email_inbox', 'audit_log'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy %I on %I for select to authenticated using (tenant_id in (select auth_tenant_ids()))',
      t || '_select', t);
    execute format(
      'create policy %I on %I for insert to authenticated with check (tenant_id in (select auth_tenant_ids()))',
      t || '_insert', t);
    execute format(
      'create policy %I on %I for update to authenticated using (tenant_id in (select auth_tenant_ids())) with check (tenant_id in (select auth_tenant_ids()))',
      t || '_update', t);
  end loop;
end $$;

-- audit_log is append-only for the app
drop policy audit_log_update on audit_log;

alter table tenants enable row level security;
alter table tenants force row level security;
create policy tenants_select on tenants for select to authenticated
  using (id in (select auth_tenant_ids()));

alter table tenant_members enable row level security;
alter table tenant_members force row level security;
create policy tenant_members_select on tenant_members for select to authenticated
  using (user_id = auth.uid());
