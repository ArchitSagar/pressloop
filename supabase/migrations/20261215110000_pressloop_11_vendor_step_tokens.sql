-- Tap-to-confirm vendor links (design: docs/design/vendor-tracker-links.md). Additive; nothing is deleted.

-- Already created in migration 01; kept so this file stands on its own. Digits with country code, for example 919876543210.
alter table vendors add column if not exists phone text;
alter table vendors drop constraint if exists vendors_phone_ck;
alter table vendors add constraint vendors_phone_ck check (phone is null or phone ~ '^[0-9]{11,15}$') not valid;

create table vendor_step_tokens (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  -- SHA-256 hex of the 128-bit token. The token itself is never stored here.
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  kind text not null check (kind in ('step', 'session')),
  vendor_id uuid not null,
  item_id uuid,
  step text,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, vendor_id) references vendors (tenant_id, id),
  foreign key (tenant_id, item_id) references po_items (tenant_id, id),
  constraint vendor_step_tokens_shape_ck check (
    (kind = 'step' and item_id is not null and step is not null) or (kind = 'session' and item_id is null and step is null)),
  constraint vendor_step_tokens_expiry_ck check (expires_at > created_at)
);
create index vendor_step_tokens_item_idx on vendor_step_tokens (tenant_id, item_id) where item_id is not null;
create index vendor_step_tokens_vendor_idx on vendor_step_tokens (tenant_id, vendor_id);

alter table vendor_step_tokens enable row level security;
alter table vendor_step_tokens force row level security;
create policy vendor_step_tokens_select on vendor_step_tokens for select to authenticated
  using (tenant_id in (select auth_tenant_ids()));
-- Only the owner creates links, always unused and valid for at most 15 days.
create policy vendor_step_tokens_insert on vendor_step_tokens for insert to authenticated
  with check (tenant_id in (select auth_tenant_ids()) and used_at is null and expires_at <= now() + interval '15 days'
    and exists (select 1 from tenant_members m where m.tenant_id = vendor_step_tokens.tenant_id and m.user_id = (select auth.uid()) and m.role = 'owner'));
create trigger vendor_step_tokens_tenant_lock before update of tenant_id on vendor_step_tokens for each row execute function forbid_tenant_change();

revoke all on vendor_step_tokens from anon, authenticated;
grant select (id, tenant_id, kind, vendor_id, item_id, step, expires_at, used_at, created_at), insert on vendor_step_tokens to authenticated;
grant select, insert, update, delete on vendor_step_tokens to service_role;

-- Read side of the vendor page: the facts about a token and its items. Decides nothing and writes nothing.
create function vendor_step_lookup(p_hash text) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  t public.vendor_step_tokens;
  cfg jsonb;
  result jsonb;
begin
  select * into t from public.vendor_step_tokens where token_hash = p_hash;
  if not found then return null; end if;
  select settings->'steps' into cfg from public.tenant_settings where tenant_id = t.tenant_id;

  select jsonb_build_object(
    'token', jsonb_build_object('tokenHash', t.token_hash, 'kind', t.kind, 'vendorId', t.vendor_id, 'itemId', t.item_id, 'step', t.step,
                                'expiresAt', t.expires_at, 'usedAt', t.used_at),
    'vendorName', (select name from public.vendors where id = t.vendor_id),
    'company', (select name from public.tenants where id = t.tenant_id),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'vendorId', p.assigned_vendor_id, 'code', i.code, 'desc', i.description, 'qty', p.qty,
        'due', coalesce(p.expected_delivery, po.po_date + 10, current_date)::text,
        'kind', case when i.type = 'carton' then 'box' else 'label' end,
        'inProduction', p.stage = 'in_production', 'delivered', p.stage in ('dispatched', 'cancelled'),
        'doneSteps', coalesce((select jsonb_agg(s.step) from public.item_steps s where s.po_item_id = p.id and s.tenant_id = p.tenant_id and s.done_at is not null), '[]'::jsonb),
        'steps', coalesce(cfg->(case when i.type = 'carton' then 'carton' else 'label' end),
          case when i.type = 'carton' then '["Paper OK","Printed","Drip off/UV","Cutting","Pasting","Dispatch"]'::jsonb else '["Printed","Dispatch"]'::jsonb end))
        order by p.expected_delivery nulls last, i.code)
      from public.po_items p
      join public.items i on i.id = p.item_id and i.tenant_id = p.tenant_id
      join public.purchase_orders po on po.id = p.po_id and po.tenant_id = p.tenant_id
      where p.tenant_id = t.tenant_id and p.archived_at is null
        and ((t.kind = 'step' and p.id = t.item_id)
          or (t.kind = 'session' and p.assigned_vendor_id = t.vendor_id and p.stage = 'in_production'))
    ), '[]'::jsonb)) into result;
  return result;
end $$;

-- Write side: one transaction that re-checks the rules, records the step with the server clock and spends a step token.
create function vendor_step_commit(p_hash text, p_item uuid, p_step text) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  t public.vendor_step_tokens;
  it record;
  cfg jsonb;
  steps text[];
  allowed text[];
  pos int;
  pending int;
  stamp timestamptz := now();
  vname text;
begin
  select * into t from public.vendor_step_tokens where token_hash = p_hash for update;
  if not found then return jsonb_build_object('status', 'invalid'); end if;
  if stamp >= t.expires_at then return jsonb_build_object('status', 'expired'); end if;
  if t.kind = 'step' then
    if t.used_at is not null then return jsonb_build_object('status', 'used'); end if;
    if p_item is distinct from t.item_id or p_step is distinct from t.step then return jsonb_build_object('status', 'invalid'); end if;
  end if;

  select p.id, p.tenant_id, p.stage, p.assigned_vendor_id, i.code, i.type into it
    from public.po_items p join public.items i on i.id = p.item_id and i.tenant_id = p.tenant_id
   where p.id = p_item and p.tenant_id = t.tenant_id and p.archived_at is null for update of p;
  if not found or it.assigned_vendor_id is distinct from t.vendor_id then return jsonb_build_object('status', 'invalid'); end if;
  if it.stage <> 'in_production' then return jsonb_build_object('status', 'not_available'); end if;

  select settings->'steps' into cfg from public.tenant_settings where tenant_id = t.tenant_id;
  select array(select jsonb_array_elements_text(coalesce(cfg->(case when it.type = 'carton' then 'carton' else 'label' end),
    case when it.type = 'carton' then '["Paper OK","Printed","Drip off/UV","Cutting","Pasting","Dispatch"]'::jsonb else '["Printed","Dispatch"]'::jsonb end))) into steps;
  allowed := case when it.type = 'carton' then steps else array(select s from unnest(steps) s where lower(trim(s)) = 'printed') end;
  pos := array_position(steps, p_step);
  if pos is null or not (p_step = any (allowed)) then return jsonb_build_object('status', 'step_not_allowed'); end if;

  if exists (select 1 from public.item_steps where tenant_id = t.tenant_id and po_item_id = p_item and step = p_step and done_at is not null) then
    if t.kind = 'step' then update public.vendor_step_tokens set used_at = stamp where id = t.id; end if;
    return jsonb_build_object('status', 'already_done');
  end if;
  select count(*) into pending from unnest(steps[1:pos - 1]) s
   where not exists (select 1 from public.item_steps d where d.tenant_id = t.tenant_id and d.po_item_id = p_item and d.step = s and d.done_at is not null);
  if pending > 0 then return jsonb_build_object('status', 'out_of_order'); end if;

  insert into public.item_steps (tenant_id, po_item_id, step, done_at, done_by) values (t.tenant_id, p_item, p_step, stamp, 'vendor-portal')
    on conflict (tenant_id, po_item_id, step) do update set done_at = excluded.done_at, done_by = excluded.done_by where public.item_steps.done_at is null;
  if t.kind = 'step' then update public.vendor_step_tokens set used_at = stamp where id = t.id; end if;

  select name into vname from public.vendors where id = t.vendor_id;
  insert into public.audit_log (tenant_id, actor, action, entity, entity_id, detail)
    values (t.tenant_id, null, 'vendor.step', 'po_items', p_item, jsonb_build_object('step', p_step, 'vendor', vname, 'token', t.id));
  insert into public.notifications (tenant_id, kind, dedupe_key, title, body, url)
    values (t.tenant_id, 'vendor_step', 'vstep:' || p_item || ':' || p_step || ':' || extract(epoch from stamp)::bigint,
            'Production update', vname || ': ' || it.code || ' ' || p_step || ' done', '/#tracker')
    on conflict (tenant_id, dedupe_key) do nothing;
  return jsonb_build_object('status', 'recorded', 'date', (stamp at time zone 'Asia/Kolkata')::date::text);
end $$;

revoke all on function vendor_step_lookup(text), vendor_step_commit(text, uuid, text) from public, anon, authenticated;
grant execute on function vendor_step_lookup(text), vendor_step_commit(text, uuid, text) to service_role;
