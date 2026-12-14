-- The earlier revokes left the signed-in role with no table rights at all, so RLS never got to run.
-- Give back only what the app needs; RLS still limits rows to the user's tenant.
grant select, insert, update on
  customers, vendors, items, purchase_orders, po_items, quote_requests, quotes,
  item_steps, delivery_changes, email_outbox, email_inbox
to authenticated;
grant select, insert on audit_log to authenticated;
grant select on tenants, tenant_members to authenticated;
grant usage on all sequences in schema public to authenticated;
