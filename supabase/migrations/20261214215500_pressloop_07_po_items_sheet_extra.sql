-- Holds the progress-sheet columns that only the owner keeps by hand (CDR received, approvals, invoice, MRN),
-- so they can be edited in the app and stay in step with the Google Sheet. Adds one column; changes no existing data.
alter table po_items
  add column sheet_extra jsonb not null default '{}'::jsonb
  check (jsonb_typeof(sheet_extra) = 'object');
