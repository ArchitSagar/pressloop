-- Vendor page stepper (design: docs/design/vendor-tracker-links.md). Replaces ONE function and nothing else.
-- vendor_step_lookup now also returns, for each item, doneOn: { "<step>": "YYYY-MM-DD" } in Asia/Kolkata.
-- Same signature, same owner and grants as migration 11, so the edge function keeps working before and after.
-- No table is touched and nothing is dropped. The function still returns no customer name and no rates.

create or replace function vendor_step_lookup(p_hash text) returns jsonb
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
        -- step name to the India calendar date it was ticked, for the vendor page stepper
        'doneOn', coalesce((select jsonb_object_agg(s.step, (s.done_at at time zone 'Asia/Kolkata')::date::text) from public.item_steps s where s.po_item_id = p.id and s.tenant_id = p.tenant_id and s.done_at is not null), '{}'::jsonb),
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

-- create or replace keeps the existing grants; stated again so the file stands on its own.
revoke all on function vendor_step_lookup(text) from public, anon, authenticated;
grant execute on function vendor_step_lookup(text) to service_role;
