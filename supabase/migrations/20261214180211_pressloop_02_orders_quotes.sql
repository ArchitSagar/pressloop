create table purchase_orders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  customer_id uuid not null,
  po_number text not null,
  po_date date,
  source_message_id text,
  pdf_path text,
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
  sr_no int not null check (sr_no > 0),
  qty numeric(12, 0) not null check (qty > 0),
  po_rate numeric(12, 4) not null check (po_rate >= 0),
  expected_delivery date,
  original_delivery date,
  is_repeat boolean not null default false,
  assigned_vendor_id uuid,
  vendor_rate numeric(12, 4) check (vendor_rate is null or vendor_rate > 0),
  award_decided_by text check (award_decided_by is null or award_decided_by in
    ('lowest-rate', 'fewest-open-items', 'least-delay', 'manual', 'usual-vendor', 'slab')),
  stage text not null default 'new' check (stage in
    ('new', 'quote_pending', 'awarded', 'in_production', 'dispatched', 'cancelled')),
  dispatched_on date,
  remarks text,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, po_id, sr_no),
  constraint po_items_dispatch_ck check ((stage = 'dispatched') = (dispatched_on is not null)),
  constraint po_items_vendor_ck check (stage not in ('awarded', 'in_production', 'dispatched') or assigned_vendor_id is not null),
  foreign key (tenant_id, po_id) references purchase_orders (tenant_id, id),
  foreign key (tenant_id, item_id) references items (tenant_id, id),
  foreign key (tenant_id, assigned_vendor_id) references vendors (tenant_id, id)
);
create index po_items_po_idx on po_items (tenant_id, po_id);
create index po_items_item_idx on po_items (tenant_id, item_id);
create index po_items_vendor_idx on po_items (tenant_id, assigned_vendor_id);
create index po_items_open_due_idx on po_items (tenant_id, expected_delivery)
  where dispatched_on is null and archived_at is null;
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
  unique (tenant_id, id),
  constraint email_outbox_sent_ck check (status <> 'sent' or sent_at is not null)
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
  foreign key (tenant_id, vendor_id) references vendors (tenant_id, id),
  constraint quote_requests_outbox_fk foreign key (tenant_id, outbox_id) references email_outbox (tenant_id, id)
);
create index quote_requests_vendor_idx on quote_requests (tenant_id, vendor_id);
create index quote_requests_outbox_idx on quote_requests (tenant_id, outbox_id) where outbox_id is not null;
create table quotes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  po_item_id uuid not null,
  vendor_id uuid not null,
  rate numeric(12, 4) not null check (rate > 0),
  source text not null check (source in ('email', 'phone', 'portal', 'slab')),
  inbox_id uuid,
  received_at timestamptz not null default now(),
  superseded_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, po_item_id) references po_items (tenant_id, id),
  foreign key (tenant_id, vendor_id) references vendors (tenant_id, id),
  constraint quotes_inbox_fk foreign key (tenant_id, inbox_id) references email_inbox (tenant_id, id)
);
create index quotes_po_item_idx on quotes (tenant_id, po_item_id);
create index quotes_vendor_idx on quotes (tenant_id, vendor_id);
create index quotes_inbox_idx on quotes (tenant_id, inbox_id) where inbox_id is not null;
create unique index quotes_one_live_per_vendor on quotes (tenant_id, po_item_id, vendor_id)
  where superseded_at is null;
create table item_steps (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  po_item_id uuid not null,
  step text not null,
  done_at timestamptz,
  done_by text check (done_by is null or done_by in ('owner', 'vendor-portal', 'email')),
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
  reason text,
  changed_at timestamptz not null default now(),
  foreign key (tenant_id, po_item_id) references po_items (tenant_id, id)
);
create index delivery_changes_item_idx on delivery_changes (tenant_id, po_item_id);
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
