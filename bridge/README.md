# Gmail and Sheet bridge (Google Apps Script)

Runs in the owner's own Google account, so emails go out from their Gmail.

1. Open https://script.google.com, create a project, and paste `Code.gs` (and `SheetSync.gs` if using the sheet).
2. Project Settings, Script Properties, add:
   - `SUPABASE_URL` your project URL
   - `SUPABASE_SERVICE_KEY` the secret key (Supabase dashboard, Settings, API Keys). Keep it only here.
   - `TENANT_ID` the tenant id of the business
   - `CUSTOMER_EMAILS` comma-separated addresses POs come from
3. Run `install` once and approve the Google permission prompt. It sets 5-minute triggers.
4. Progress sheet (two-way): open Arjun's progress Google Sheet, then Extensions, Apps Script. Paste `Code.gs` and `SheetSync.gs`, add the same Script Properties as above, and run `install` once. It adds the 10-minute sheet sync as well as the Gmail triggers. A tab named `PressLoop` is created with the same columns as the existing progress sheet. Expected delivery and Remarks are two-way. Columns CDR received, Approval sent, Approval received, PO sent date, Invoice Qty, MRN QTY and Invoice No belong to the sheet and are never overwritten.
5. Spam: `pullInbox` searches all mail except Trash, so a PO or vendor reply that lands in Spam is read, and the thread is moved back to the Inbox.

The service key bypasses row-level security, so this script sets `tenant_id` itself on every write.
