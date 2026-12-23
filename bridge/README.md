# Gmail and Sheet bridge (Google Apps Script)

Runs in the owner's own Google account, so emails go out from their Gmail.

1. Open https://script.google.com, create a project, and paste `Code.gs` (and `SheetSync.gs` if using the sheet).
2. Project Settings, Script Properties, add:
   - `SUPABASE_URL` your project URL
   - `SUPABASE_SERVICE_KEY` the secret key (Supabase dashboard, Settings, API Keys). Keep it only here.
   - `TENANT_ID` the tenant id of the business
   - `CUSTOMER_EMAILS` is no longer needed. Customer addresses are kept in the app: Settings, Client. An old value is copied there once.
3. Run `install` once and approve the Google permission prompt. It sets 5-minute triggers.
4. Progress sheet (two-way), automatic reminders and the rest: keep ONE Apps Script project for everything. Do not make a second project, because two copies of the bridge would both send the same approved emails and read the same inbox. In the project that already holds `Code.gs`, add the files `SheetSync.gs` and `AutoReminders.gs`, replacing `Code.gs` and `Backup.gs` with the latest copies. Add one Script Property, `PROGRESS_SHEET_ID` (the long id in the progress sheet's address, between `/d/` and `/edit`). Run `install` once. It removes the old triggers and sets them again, so nothing doubles. It sets the Gmail send and read triggers (5 minutes), the sheet sync (10 minutes) and the hourly automatic reminder check. A tab named `PressLoop` is created in the progress sheet with the same columns as the existing one. Expected delivery, Remarks and the seven hand-kept columns (CDR received, Approval sent, Approval received, PO sent date, Invoice Qty, MRN QTY, Invoice No) are two-way. To try automatic reminders right away, run `autoRemindersNow` once from the editor. If you only want to add the sheet sync to a project that is already running, run `installSheetSync` instead of `install`.
5. Gmail drafts and vendor emails (`Drafts.gs`): add the file `Drafts.gs` next to `Code.gs` and `Push.gs`, and replace `Code.gs`. Apply Supabase migrations 10 and 11 BEFORE pasting the new `Code.gs`, because the bridge now writes columns they add. `install` replaces the old 5-minute `sendApproved` trigger with `outboxTick`, which makes real Gmail drafts, sends the draft the owner taps Send on, notices drafts sent from Gmail, and then runs `sendApproved` for older emails. It holds a script lock, so two runs never overlap. If more than 5 drafts, and more than half of the tracked ones, look gone in one run, it changes nothing and raises a "Gmail drafts look missing" notification. To roll back, set Settings, Vendor email subjects, Quote emails to "Send from the app", and put the old `Code.gs` back. `appsscript.json` pins the permissions (no new Google permission is needed; Gmail drafts are covered by the existing Gmail scope). In Project Settings tick "Show appsscript.json" and paste it only if you want the pin.
6. Label orders (22 Dec): apply migration 13 BEFORE replacing `Code.gs`, `Drafts.gs` and `AutoReminders.gs`. No new Google permission is needed.
7. Spam: `pullInbox` searches all mail except Trash, so a PO or vendor reply that lands in Spam is read, and the thread is moved back to the Inbox.

The service key bypasses row-level security, so this script sets `tenant_id` itself on every write.

## Push the code with clasp (instead of copy and paste)

`.clasp.json` and `.claspignore` sit at the repo root. They push only `bridge/*.gs` and `bridge/appsscript.json`. Run these from the repo root:

1. Once per laptop: `npm i -g @google/clasp`, then turn on "Google Apps Script API" at https://script.google.com/home/usersettings, then `clasp login`.
2. Put the project's Script ID in `.clasp.json` in place of `PUT_SCRIPT_ID_HERE` (Apps Script editor, Project Settings, IDs, Script ID).
3. `npm run bridge:status` lists what will be pushed. `npm run bridge:push` pushes it. If clasp asks about the manifest, say yes.
4. clasp does not set Script Properties or triggers. Add the properties by hand (step 2 above) and run `install` from the editor as the Gmail owner.

`clasp push` replaces every file in the Apps Script project with the repo's copy, so edit the code in the repo, not in the editor.
