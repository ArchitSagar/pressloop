# Gmail and Sheet bridge (Google Apps Script)

Runs in the owner's own Google account, so emails go out from their Gmail.

1. Open https://script.google.com, create a project, and paste `Code.gs` (and `SheetSync.gs` if using the sheet).
2. Project Settings, Script Properties, add:
   - `SUPABASE_URL` your project URL
   - `SUPABASE_SERVICE_KEY` the secret key (Supabase dashboard, Settings, API Keys). Keep it only here.
   - `TENANT_ID` the tenant id of the business
   - `CUSTOMER_EMAILS` comma-separated addresses POs come from
3. Run `install` once and approve the Google permission prompt. It sets 5-minute triggers.
4. Progress sheet (two-way), automatic reminders and the rest: keep ONE Apps Script project for everything. Do not make a second project, because two copies of the bridge would both send the same approved emails and read the same inbox. In the project that already holds `Code.gs`, add the files `SheetSync.gs` and `AutoReminders.gs`, replacing `Code.gs` and `Backup.gs` with the latest copies. Add one Script Property, `PROGRESS_SHEET_ID` (the long id in the progress sheet's address, between `/d/` and `/edit`). Run `install` once. It removes the old triggers and sets them again, so nothing doubles. It sets the Gmail send and read triggers (5 minutes), the sheet sync (10 minutes) and the hourly automatic reminder check. A tab named `PressLoop` is created in the progress sheet with the same columns as the existing one. Expected delivery, Remarks and the seven hand-kept columns (CDR received, Approval sent, Approval received, PO sent date, Invoice Qty, MRN QTY, Invoice No) are two-way. To try automatic reminders right away, run `autoRemindersNow` once from the editor. If you only want to add the sheet sync to a project that is already running, run `installSheetSync` instead of `install`.
5. Spam: `pullInbox` searches all mail except Trash, so a PO or vendor reply that lands in Spam is read, and the thread is moved back to the Inbox.

The service key bypasses row-level security, so this script sets `tenant_id` itself on every write.
