# Gmail and Sheet bridge (Google Apps Script)

Runs in the owner's own Google account, so emails go out from their Gmail.

1. Open https://script.google.com, create a project, and paste `Code.gs` (and `SheetSync.gs` if using the sheet).
2. Project Settings, Script Properties, add:
   - `SUPABASE_URL` your project URL
   - `SUPABASE_SERVICE_KEY` the secret key (Supabase dashboard, Settings, API Keys). Keep it only here.
   - `TENANT_ID` the tenant id of the business
   - `CUSTOMER_EMAILS` comma-separated addresses POs come from
3. Run `install` once and approve the Google permission prompt. It sets 5-minute triggers.
4. For the sheet, create a Google Sheet, open Extensions, Apps Script from it, paste `SheetSync.gs` and `Code.gs`, and run `syncSheet` (add a time trigger to repeat it).

The service key bypasses row-level security, so this script sets `tenant_id` itself on every write.
