# PressLoop handoff

Read this first in any new session. Newest entries at the top.

## 2026-12-23: Apps Script bridge pushed with clasp, move to Arjun's account

### Decisions
- Keep the Apps Script bridge for Arjun (the one client) for now. It runs in the Gmail owner's own account, reads POs (mails from @biodilpharma.com with a PDF) and sends mails from that Gmail.
- Later, when PressLoop serves more than one business, switch from Apps Script to a domain plus Cloudflare email routing (forwarding) instead of one script per client.
- The code lives in the repo (`bridge/`) and is pushed with clasp. No more copy and paste into the editor. Edit in the repo only, because `clasp push` overwrites the project's files.

### What was added
- `.clasp.json` at the repo root: `rootDir` is `bridge`, `scriptId` is the placeholder `PUT_SCRIPT_ID_HERE`. No script ID was found in the repo or its history.
- `.claspignore` at the repo root: only `bridge/*.gs` and `bridge/appsscript.json` are pushed (checked with `clasp show-file-status`, clasp 3.4.1).
- npm scripts: `bridge:status`, `bridge:push`, `bridge:open`.
- `bridge/README.md`: section "Push the code with clasp".
- No secrets in the code. Everything secret is read from Script Properties (`SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `TENANT_ID`, `PUSH_HOOK_SECRET`, `PROGRESS_SHEET_ID`, `BACKUP_SHEET_ID`).

### One-time setup on Vaibhav's laptop
1. `npm i -g @google/clasp`
2. Turn on "Google Apps Script API" at https://script.google.com/home/usersettings
3. `clasp login` (Vaibhav's own Google account)
4. Test on the current project first: put its Script ID in `.clasp.json`, run `npm run bridge:status`, then `npm run bridge:push`.

### Arjun visit: move the bridge to Arjun's account
1. Arjun: at https://script.google.com create a new empty project (name it "PressLoop bridge"). Share it with Vaibhav's Gmail as Editor.
2. Vaibhav: copy the new project's Script ID (Project Settings, IDs) into `.clasp.json`, then `npm run bridge:push`.
3. Vaibhav: in the new project, Project Settings, Script Properties, add by hand, copying values from the old project: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `TENANT_ID`, `PUSH_HOOK_SECRET`, `PROGRESS_SHEET_ID`, `BACKUP_SHEET_ID` (only the ones set in the old project). Do not copy state keys (`INBOX_SEEN`, `OWNER_EMAIL`, `SENT_...`, `AUTO_REMINDER_DAY`, `CUSTOMERS_COPIED`); the script rebuilds them for Arjun's Gmail.
4. Share the progress sheet and the backup sheet with Arjun's Google account as Editor, or the sheet sync and backup will fail in his project.
5. In the OLD project, open Triggers and delete every trigger before step 6. Two live projects would both send the same approved emails.
6. Arjun: open the new project, pick `install`, press Run, and Allow. Then run `installBackup` and `installPushTrigger` if the old project used them (run them after `install`, because `install` deletes all triggers first). Vaibhav should not run these himself: triggers run as whoever installs them, and they must run as Arjun.
7. Run `bridgeCheck` from the editor to see the properties, triggers and Supabase link in the log.

### Things to watch after the switch
- Quote emails waiting as Gmail drafts were made in the old Gmail. Send or cancel them in the app before the switch, so the new project does not see them as missing drafts.
- On its first run the new project reads the last 3 days of Arjun's mail. Already saved mails are skipped (Supabase `on_conflict` on `gmail_message_id`).

### Still open
- Vaibhav to send the Script ID of the current project (or Arjun's new one) so it can go in `.clasp.json`.
