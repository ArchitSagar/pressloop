# Restoring from the backup sheet

The backup sheet holds one tab per table, refreshed every night. It is a read-only copy, so the app never reads from it.
The `_last_run` tab shows when it last ran and how many rows each table had.

If the database is lost:
1. Create a new Supabase project and run the files in `supabase/migrations/` in order (SQL editor).
2. Create the `tenants` row again (same `id` as before, copy it from any tab's `tenant_id` column) and link your login in `tenant_members`.
3. For each tab, in this order, use File, Download, CSV, then Table Editor, Import data from CSV:
   customers, vendors, email_outbox, email_inbox, items, purchase_orders, po_items, quote_requests, quotes, item_steps, delivery_changes, audit_log.
   Empty cells import as null. JSON columns come in as text and are accepted as JSON.
4. Check row counts against `_last_run`.

Limits: the backup is as fresh as the last night's run. Email bodies are cut at 45,000 characters. PDFs are not in the backup, but the original POs stay in Gmail.
