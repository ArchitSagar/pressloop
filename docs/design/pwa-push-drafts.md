# Design: Installable PWA with web push, and real Gmail drafts for vendor emails

Status: proposed, 2026-12-15. Owner: architect. Gates: devops, security, operations, lawyer (new outbound email path), designer (install and notification UX).

## 0. Critic notes before anything is built
1. **There is no quote PDF today.** Quote and PO emails are an HTML table built by `mailHtml()` in `dialogs.tsx`. `email_outbox.attachment_paths` exists but `sendApproved` ignores it. The only PDFs in the system are the *customer's* POs in `pressloop/<tenant>/inbox/`. Do not attach those to vendor emails: the quote request rule is "no rates and no Biodeal name", and the customer PO carries both. v1 sends quote drafts **without a PDF**. Section B.6 says how a PDF can be added later.
2. **Editing in two places is the costly part.** Draft create, send and sent-detection are cheap. Editing one draft from both the app and Gmail needs hashing, conflict handling and a second editor path. Once a draft has been edited in Gmail its HTML is no longer the app's intro + table + outro, so the structured editor cannot reopen it. Ship B1 (create, send, detect, mark sent) first. Build B2 (app edits an existing Gmail draft, plus conflicts) only if the owner actually edits on the phone in the app and not in the Gmail app.
3. **The offline shell is worth little.** Every screen needs live Supabase data. The service worker caches the shell so the installed app opens and says "You are offline". It does not cache data.
4. **iOS login trap.** Login is a magic link (`signInWithOtp` with `emailRedirectTo`). On iOS the link opens in Safari, which has storage separate from the Home Screen app, so the installed app stays logged out. The fix (required for iOS) is to also accept the 6-digit email code (`verifyOtp({ type: 'email' })`) inside the app.
5. **Existing bug found:** `quote_requests.sent_at` is never written, so the quote-response metric is always empty. B fixes it, because the bridge sets it on send.
6. A delay push only helps when the bridge caused the delay (sheet sync, vendor reply). There is no point pushing the owner's own edits back to him.

## A. Installable PWA and web push (HLD)
**Goal:** Install on Android and iOS 16.4+. Push "New PO received", "Reminder ready to approve", "Delivery date moved (from sheet)" and "Gmail draft needs a look". A tap opens the right screen.
**Non-goals:** offline data, background sync, native apps, paid push services, per-user notification rules beyond on/off per kind.

```mermaid
flowchart LR
  Gmail -->|5 min trigger| AS[Apps Script bridge<br/>service key, PUSH_HOOK_SECRET]
  AS -->|REST insert email_inbox / delivery_changes| PG[(Supabase Postgres<br/>RLS)]
  PG -->|AFTER INSERT trigger| N[notifications row]
  AS -->|POST x-push-secret| EF[Edge Function push-dispatch<br/>VAPID private key]
  EF -->|read subs, claim notifications| PG
  EF -->|encrypted Web Push| PS[FCM / Apple / Mozilla push service]
  PS --> SW[sw.js on device] -->|notificationclick| APP[React app #inbox or #po/X]
  APP -->|upsert own subscription, anon key + user JWT| PG
  CF[Cloudflare Workers static assets] -->|index.html, sw.js, manifest| APP
```

**Trust boundaries.** Browser holds the publishable key, the user JWT and the VAPID *public* key. Cloudflare serves static files only and holds no secrets. Apps Script holds the service key and `PUSH_HOOK_SECRET`. The Edge Function holds `VAPID_PRIVATE_KEY` and `PUSH_HOOK_SECRET`. Supabase injects `SUPABASE_SERVICE_ROLE_KEY` into every Edge Function's environment; that is the one deviation from "service key only in Apps Script" and needs security sign-off (ADR 1). It is mitigated because the function takes no free-form input and is gated by a secret header.

**Why the bridge triggers the push and no DB webhook is used:** every event worth pushing (a new PO, a sheet-driven date change, an auto reminder) is written by the bridge, so the bridge already knows when to call. A pg_net webhook would add a secret in Vault, no retries and one more moving part, and would only help for app-originated events, which are not push-worthy.

**Rejected options**
- *Cloudflare Worker as push sender.* It would turn the assets-only deploy into a Worker that holds a privileged database credential: a second privileged secret holder plus new CI. The Edge Function is free and already next to the data.
- *vite-plugin-pwa / Workbox.* Adds a generated, hard-to-audit service worker and a build plugin for what is about 120 lines: two cache rules, push and notification click. Also rejected: *Apps Script sends the push itself*. Web Push needs ECDH P-256 and ES256 JWT signing, and Apps Script only offers RSA and HMAC.

**Failure modes.** Push service answers 404 or 410: set the subscription's `revoked_at`. 429 or 5xx: leave the notification unsent, and the next bridge call retries it (at most 3 attempts, then `push_error`). Bridge down: no pushes, and the Today list still shows everything. iOS silently drops a subscription: the app re-upserts on every open. VAPID private key leaked: rotate it (all devices resubscribe on next open, see A.4). Permission denied: the Settings card explains how to re-enable it. Mass event (a sheet sync moves 40 dates): the guard sends **one** summary push per tenant per run when more than 5 notifications are pending.

**Cost on the free tier.** Edge Functions allow 500k invocations a month, and we use at most about 300 a day. Web Push services are free. Workers static assets are free. Apps Script gets one extra UrlFetch per run that produced notifications.

### A.1 Front end (LLD)
- `apps/web/public/sw.js`, hand-written, no build step:
  - `install`: `skipWaiting()`.
  - `activate`: `clients.claim()` and delete caches whose name is not `pl-shell-v1` or `pl-assets`.
  - `fetch`, same origin only (never touch `*.supabase.co`). Navigations are network-first with a fallback to the cached `/index.html`. `/assets/*` (hashed, immutable) is cache-first, capped at 60 entries. Everything else passes through.
  - `push`: `showNotification(title, { body, tag, data: { url }, icon: '/icon-192.png', badge: '/icon-192.png' })`. Every push must show a notification, because iOS revokes permission after silent pushes. Then `setAppBadge?.(n)`.
  - `notificationclick`: find a window client on the origin, `focus()` it and `navigate(url)`, else `clients.openWindow(url)`.
  - `pushsubscriptionchange`: no session exists in the service worker, so it only writes a flag to IndexedDB and the app re-upserts on next open.
- Deep links use the existing hash router (`App.tsx`): new PO goes to `/#inbox` (the PO does not exist until the owner imports it), a delay goes to `/#po/<po_number>`, reminder and draft events go to `/#today`.
- `main.tsx`: register `/sw.js` (scope `/`) only when `import.meta.env.PROD`.
- `apps/web/src/pwa.ts`:
  - `pushSupport(): 'ok' | 'needs-install-ios' | 'ios-too-old' | 'unsupported'`
  - `subscribePush(db): Promise<'granted' | 'denied' | 'unsupported'>`, which must run inside a click handler
  - `refreshSubscription(db): Promise<void>`, called on app start: upserts `last_seen_at` and the key id
  - `unsubscribePush(db): Promise<void>`, which sets `revoked_at` and does not delete
- Manifest fixes: add `"id":"/"`, `"scope":"/"`, `"description"` and `"lang":"en-IN"`, plus two `screenshots` (narrow and wide) for the richer Android install sheet. `index.html` adds `apple-mobile-web-app-title` and `apple-mobile-web-app-status-bar-style=default`. Icons are already fine.
- New `apps/web/public/_headers` (Workers static assets supports it):
  - `/sw.js`: `Cache-Control: no-cache`
  - `/manifest.webmanifest`: `Content-Type: application/manifest+json`

### A.2 Install and permission UX (a card on Today, plus "Notifications on this device" in Settings)
- Detect installed with `matchMedia('(display-mode: standalone)').matches || navigator.standalone`.
- **Android (Chrome, Edge, Samsung):** keep the `beforeinstallprompt` event. "Install PressLoop" calls `prompt()`. Hide the card on `appinstalled`. Firefox gets the text "Menu, then Install". Android can push from a tab too, so the "Turn on alerts" button shows whether or not the app is installed.
- **iOS Safari, not installed:** steps with icons. 1) Tap Share (the square with an arrow). 2) Choose "Add to Home Screen". 3) Keep "Open as Web App" on. 4) Tap Add, open PressLoop from the Home Screen, log in with the 6-digit code, then tap "Turn on alerts". In Chrome on iOS or the Gmail in-app browser, show "Open this page in Safari first". On iOS below 16.4, show "Update iOS to get alerts".
- `Notification.requestPermission()` is only ever called from the "Turn on alerts" button tap, never on load. If permission is denied, show the path: iOS Settings > Notifications > PressLoop; Android, site settings.
- Dismissing a card hides it for 14 days (localStorage `pl-install-dismissed-at`, a UTC ms instant).
- "Send a test alert" calls `push-dispatch` with the user JWT and goes only to the caller's own subscriptions, limited to 1 per minute.

### A.3 Data (migration `..._pressloop_09_push.sql`)
```sql
create table push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null, p256dh text not null, auth text not null,
  vapid_key_id text not null,          -- first 8 chars of the public key; a mismatch makes the app resubscribe
  platform text check (platform in ('android','ios','desktop','other')),
  user_agent text, created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(), last_ok_at timestamptz,
  fail_count int not null default 0, revoked_at timestamptz,
  unique (tenant_id, endpoint));
create table notifications (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  kind text not null check (kind in ('po_new','delay','reminder_ready','draft_attention','test')),
  dedupe_key text not null,            -- idempotency key, e.g. 'po:'||gmail_message_id
  title text not null, body text not null, url text not null,
  created_at timestamptz not null default now(),
  claimed_at timestamptz, sent_at timestamptz, attempts int not null default 0, push_error text,
  unique (tenant_id, dedupe_key));
```
- RLS (enable plus force on both tables):
  - `push_subscriptions`: select, insert and update `using/with check (tenant_id in (select auth_tenant_ids()) and user_id = (select auth.uid()))`.
  - `notifications`: select for tenant members only. There is no insert or update for `authenticated`.
  - Grants: `authenticated` gets select, insert and update on `push_subscriptions` and select on `notifications`. `service_role` gets all. `anon` gets nothing. No delete anywhere: rows are revoked or archived. Add the `forbid_tenant_change` trigger to both tables.
- Triggers (`security definer`, `search_path = ''`) insert into `notifications ... on conflict do nothing`:
  - On `email_inbox` AFTER INSERT where `kind='po'`: "New PO received", body = the subject, url `/#inbox`, key `po:<gmail_message_id>`. `Prefer: resolution=ignore-duplicates` means a re-read mail never fires this trigger.
  - On `delivery_changes` AFTER INSERT where `auth.uid() is null` (service role) and `new_date > old_date`: key `delay:<id>`.
  - On `email_outbox` AFTER INSERT where `meta->>'auto'='true'`: key `reminder:<id>`.
  - On `email_outbox` when it enters `draft_missing` or gets a conflict (part B): key `outbox:<id>:<status>`.
  - Each trigger checks `tenant_settings.settings->'push'->>kind <> 'false'`. These rules live in tenant config.
- RPC `claim_notifications(p_limit int)` is `service_role` only. It runs `update ... set claimed_at=now(), attempts=attempts+1 where id in (select id ... where sent_at is null and attempts < 3 and (claimed_at is null or claimed_at < now()-interval '5 min') for update skip locked limit p_limit) returning *`.

### A.4 Push sender and secrets
- **Edge Function `push-dispatch`** (Deno), deployed with `verify_jwt=false` because it checks auth itself.
  - **Dispatch mode:** header `x-push-secret`, compared in constant time with `PUSH_HOOK_SECRET`. Body `{ limit?: number }`, default 20. Returns `{ sent, failed, revoked, summarized }`.
  - **Test mode:** `Authorization: Bearer <user JWT>`, checked with `auth.getUser()`. Sends to that user's own subscriptions only.
- Library: `npm:web-push@3`. Day-one spike on the Edge runtime. If its node-crypto ECDH fails, the fallback is `jsr:@negrel/webpush` (Web Crypto).
- Payload is JSON `{ title, body, url, tag: dedupe_key }`, under 3 KB, with `TTL: 86400` and `urgency: 'high'` for `po_new`.
- **Where VAPID keys live:**
  - Generate once on a trusted laptop with `npx web-push generate-vapid-keys` (base64url, raw P-256).
  - Public key: `VITE_VAPID_PUBLIC_KEY` in the Cloudflare build env, also an Edge secret `VAPID_PUBLIC_KEY`. It is public by design.
  - Private key: Edge secret `VAPID_PRIVATE_KEY` only (`supabase secrets set`). Never in the repo, the bundle, Apps Script or `.env` files that get committed.
  - `VAPID_SUBJECT=mailto:<ops address>` is an Edge secret.
  - `PUSH_HOOK_SECRET` (32 random bytes) is an Edge secret and an Apps Script property.
  - Rotation: new pair, redeploy the web app with the new public key, and old subscriptions get 403 and are revoked. On next open the app sees a `vapid_key_id` mismatch and resubscribes.
- **Bridge:** at the end of `pullInbox`, `syncSheet` and `autoReminders`, if that run inserted anything, `UrlFetchApp.fetch(SUPABASE_URL + '/functions/v1/push-dispatch', { method: 'post', headers: { 'x-push-secret': ... } })`. `autoReminders` also calls it once an hour as the retry sweep.

## B. Gmail drafts flow (HLD)
**Flow:**
1. A PO arrives and a push goes out.
2. The owner imports and confirms the PO (existing `importPo`).
3. The Quote dialog's primary button becomes "Create Gmail drafts". It inserts outbox rows with `delivery_mode='gmail_draft'`, `status='draft_requested'`.
4. The bridge runs `GmailApp.createDraft` and stores `gmail_draft_id` and `gmail_thread_id`.
5. Edits happen in Gmail (synced back) or, in B2, in the app (`GmailDraft.update`).
6. App Send sets `send_requested`, and the bridge calls `draft.send()` on **that** draft.
7. Sent from Gmail directly: the bridge detects it, or the owner taps "Mark as sent via Gmail".

The legacy path (`approved` then `GmailApp.sendEmail`) stays for chase and PO emails.

**Rejected options:**
- *Keep `sendEmail` and only mirror a copy into Drafts.* That gives two sources of truth, and an edit in Gmail would be silently ignored.
- *Gmail Advanced Service (Gmail API, raw MIME).* It allows a custom `X-PressLoop-Outbox` header for exact matching, but needs hand-built MIME for attachments and an extra service to enable. It is the upgrade path if thread matching proves unreliable.

### B.1 Outbox state machine (delivery_mode = 'gmail_draft')
| from | event (actor) | to |
|---|---|---|
| (new) | owner confirms quote drafts (app) | draft_requested |
| draft_requested | draft created or adopted (bridge) | gmail_draft |
| gmail_draft | owner taps Send (app) | send_requested |
| send_requested | owner taps Undo before the bridge picks it up (app) | gmail_draft |
| send_requested | `draft.send()` ok (bridge), `sent_via='bridge'` | sent |
| gmail_draft, send_requested | draft gone and exactly one Sent match (bridge), `sent_via='gmail_detected'` | sent |
| gmail_draft, send_requested | draft gone and 0 or more than 1 match (bridge) | draft_missing |
| gmail_draft, send_requested, draft_missing | "Mark as sent via Gmail" (app, owner), `sent_via='gmail_manual'` | sent |
| draft_missing | "Recreate draft" (app) | draft_requested (clears gmail ids) |
| draft_requested, gmail_draft, draft_missing | Cancel (app); the bridge deletes the Gmail draft | cancelled |
| any non-terminal | 5 failed bridge attempts | failed |

`sent`, `cancelled` and `failed` are terminal. Content edits (`to_email`, `subject`, `body_html`) are allowed only in `draft_requested` and `gmail_draft`. A conflict blocks `send_requested`.

### B.2 Data (migration `..._pressloop_10_outbox_gmail_drafts.sql`, additive)
```sql
alter table email_outbox
  add column delivery_mode text not null default 'direct' check (delivery_mode in ('direct','gmail_draft')),
  add column gmail_draft_id text, add column gmail_thread_id text, add column gmail_message_id text,
  add column gmail_hash text,                 -- sha256 of to|subject|body as READ BACK from Gmail
  add column app_rev int not null default 0,  -- bumped by trigger on app content edits
  add column synced_rev int not null default 0,
  add column gmail_synced_at timestamptz, add column claimed_at timestamptz,
  add column send_requested_at timestamptz, add column attempts int not null default 0,
  add column sent_via text check (sent_via in ('legacy','bridge','gmail_detected','gmail_manual')),
  add column conflict jsonb;                  -- {app_to, app_subject, app_body_html, at} or null
-- status check: add 'draft_requested','gmail_draft','send_requested','draft_missing'
create unique index email_outbox_gmail_draft_uq on email_outbox (tenant_id, gmail_draft_id) where gmail_draft_id is not null;
```
- **RLS:** RLS cannot see OLD, so transitions are enforced by a `BEFORE UPDATE` trigger `email_outbox_transition_guard`. It is skipped when `auth.uid() is null` (bridge). For `authenticated` it allows only the app rows of B.1, requires `role='owner'` for send, mark-sent and cancel, bumps `app_rev` when content changes, and rejects content edits outside the allowed states.
  - A new permissive update policy covers `delivery_mode='gmail_draft'` rows in non-terminal states plus `sent`. A matching insert policy allows `status in ('draft','draft_requested')`.
  - The `gmail_*`, `synced_rev`, `claimed_at` and `attempts` columns are revoked for `authenticated` with a column-level grant: `grant update (status, to_email, subject, body_html, conflict, send_requested_at, sent_at, sent_via, meta) on email_outbox to authenticated` after `revoke update`. Check that existing `approveReminder` and `cancelReminder` still pass.
- Every state change writes an `audit_log` row: `outbox.draft_created`, `outbox.gmail_edit_pulled`, `outbox.app_edit_pushed`, `outbox.sent`, `outbox.sent_detected`, `outbox.marked_sent`, `outbox.draft_missing`, `outbox.conflict` and `outbox.guard`. The bridge writes these with `actor=null`.

### B.3 Bridge `outboxTick()` (replaces the `sendApproved` trigger, which stays callable)
- Take `LockService.getScriptLock().tryLock(0)` and exit if it is held. Today a slow run can overlap the next trigger and double-send.
- Make one REST read of non-terminal `gmail_draft` rows (limit 50). If there are none, run only legacy `sendApproved` and return. Keep the trigger runtime low: consumer accounts get 90 minutes a day.
- Make one `GmailApp.getDrafts()` call and map `draftId` to `GmailDraft`.
- **Mass-change guard:** if more than 5 tracked drafts or more than 50% of them are missing in one run (an empty list from a transient error, or a bulk delete), change nothing. Write `outbox.guard` and a `draft_attention` notification. Also cap creates and sends at 20 each per run.
- For each row, in a fixed order, every PATCH is **conditional** (`?id=eq.X&status=eq.<expected>&app_rev=eq.<seen>`, `Prefer: return=representation`). An empty result means the app moved the row, so skip it until the next run.
  1. **draft_requested:** first *adopt*. If the row has `claimed_at`, or a draft exists with the same `to` and `subject` created after `created_at`, store its id. Only otherwise set `claimed_at`, then `createDraft(to, subject, plain, { htmlBody, attachments })`. Read the draft back, store `gmail_draft_id`, `gmail_thread_id = draft.getMessage().getThread().getId()`, `gmail_hash`, `synced_rev=app_rev`, and set status `gmail_draft`.
  2. **Draft id missing from the map:** search `in:sent to:<to_email> after:<floor(created_at epoch seconds)>`. Keep messages in `gmail_thread_id`, or with a matching normalized subject and a date after `created_at`. Exactly one match means `sent` and `gmail_detected` with `sent_at = message.getDate()`. Otherwise the status becomes `draft_missing`.
  3. **Pull:** hash the current draft. If it differs from `gmail_hash`, and `app_rev == synced_rev`, copy to, subject and body into the row, update the hash and log `gmail_edit_pulled`. If `app_rev > synced_rev` too, store the app version in `conflict`, take the Gmail version into the row and return a `send_requested` row to `gmail_draft`.
  4. **Push (B2):** if `app_rev > synced_rev` and there is no conflict, run `draft.update(to, subject, plain, { htmlBody, attachments })`. `update` replaces attachments, so re-attach them. Re-read the hash and set `synced_rev=app_rev`. The draft id stays the same and the message id changes.
  5. **send_requested** with no conflict: `msg = draft.send()`, then PATCH `sent`, `sent_via='bridge'`, `gmail_message_id`, `sent_at`. Also set `quote_requests.sent_at` where `outbox_id` matches and it is null. If the PATCH fails after a send, the next run takes step 2 and finds the message, so nothing is sent twice.
  6. **cancelled** with `gmail_draft_id` still in the map: `draft.deleteDraft()` and clear the id. This is idempotent because a missing id means there is nothing to do.
- Errors: `attempts++`, `error` text, and `failed` at 5. One error never stops the loop.
- **Three runs change nothing:** created rows have ids, so no second create. The hash matches, so no pull. The revs are equal, so no push. Sent rows are terminal. Adopting covers a crash between create and PATCH.

### B.4 App (types in `packages/core/src/outbox.ts`, pure and tested; the bridge mirrors them, and both run one shared JSON vector file)
```ts
export type OutboxStatus = 'draft'|'approved'|'sent'|'failed'|'cancelled'|'draft_requested'|'gmail_draft'|'send_requested'|'draft_missing';
export type OutboxEvent = 'confirm'|'created'|'send'|'undo'|'sent_bridge'|'sent_detected'|'mark_sent'|'missing'|'recreate'|'cancel'|'fail';
export function nextOutboxStatus(from: OutboxStatus, ev: OutboxEvent): OutboxStatus | null;
export interface SentCandidate { threadId: string; to: string; subject: string; dateMs: number }
export function matchSent(row: { threadId: string | null; to: string; subject: string; createdMs: number }, c: SentCandidate[]): { kind: 'one'; at: number } | { kind: 'none' } | { kind: 'ambiguous'; n: number };
export function normSubject(s: string): string; // trims, collapses spaces, strips leading Re:/Fwd:
```
- `Store` additions:
  - `queueGmailDrafts(po, itemIds, drafts)`, which replaces `sendQuoteRequests` when `settings.email.gmailDrafts` is on
  - `editOutbox(id, { to, subject, html }, seenRev)`
  - `requestSend(id)`, `undoSend(id)`, `markSentViaGmail(id)`, `recreateDraft(id)`, `resolveConflict(id, keep: 'gmail' | 'app')`, `cancelOutbox(id)`
- `Snapshot.outbox: OutboxView[]` with `{ id, status, to, subject, html, pendingSync: boolean, conflict, gmailUrl }`.
- `gmailUrl = https://mail.google.com/mail/#drafts?compose=<message id>` is best-effort. Fall back to `#drafts`.
- `pendingSync` (`app_rev > synced_rev` or `status` in `draft_requested` / `send_requested`) shows "Updating Gmail, up to 5 minutes".
- Gmail-sourced HTML is rendered only in `<iframe sandbox srcdoc>` and is never put into the DOM directly.

### B.5 Time-zone rules (both features)
- All instants are `timestamptz`, written as ISO UTC (`toISOString()`) by the bridge, the app and the Edge Function.
- Gmail searches use **epoch seconds** (`after:1734240000`), never `after:yyyy/mm/dd`, which Gmail reads in the account's time zone. That is the same class of bug as the sheet date shift.
- Plain dates (`po_date`, `expected_delivery`, `new_date`) go into push text as strings formatted with the existing `fmt()`, with no `Date` conversion.
- Instants shown to people use `Asia/Kolkata`, as today. Move that to tenant config when a second tenant arrives.
- The Apps Script project time zone must not affect any value. Tests run under UTC, Asia/Kolkata and America/Los_Angeles.

### B.6 PDF attachments
v1 has none (see 0.1). If one is needed later (most likely for `purchase_order` emails), the app renders it from the same data, uploads it to `pressloop/<tenant>/outbox/<outbox_id>.pdf` and stores the path in `attachment_paths`. The bridge fetches those bytes from Storage with the service key for both `createDraft` and every `update`. If a pulled Gmail draft has a different attachment count, `outbox.gmail_edit_pulled` records it and the app shows "PDF removed in Gmail". The bridge never generates PDFs, so the bytes are the same on both sides.

### B.7 OAuth scopes
`GmailApp.createDraft`, `GmailDraft.update/send/deleteDraft` and `getDrafts` are covered by `https://mail.google.com/`, which `GmailApp` already requests. **No new Google scope is needed.** Add `appsscript.json` to the repo to pin the scopes explicitly, so a future edit cannot widen them silently:
- `mail.google.com`
- `script.external_request`
- `script.scriptapp`
- `spreadsheets`

`LockService` needs no scope. The owner re-approves once after `install` runs.

### B.8 Failure cases
- **Draft deleted in Gmail:** `draft_missing`, with a push, and three buttons: Recreate, Mark as sent via Gmail, Cancel.
- **Edited on both sides:** Gmail wins into the row, the app copy goes into `conflict`, and Send stays blocked until the owner picks one.
- **Bridge lag up to 5 minutes:** the UI says so. Undo is possible while the row is `send_requested`. Mark-sent races with detection safely, because both target `sent` with a conditional PATCH.
- **Owner marked it sent but never sent it:** if the draft still exists 30 minutes after a `gmail_manual` mark, write `outbox.unconfirmed` and a `draft_attention` push.
- **Daily recipient quota:** consumer Gmail allows 100 a day, so on a quota error `draft.send()` stays `send_requested` with the error shown.
- **Two bridge copies running:** the lock and the conditional PATCHes keep the effect to one, and README step 4 already forbids two copies.

### Migration and rollback
1. 09 and 10 are additive. Rollback level 1 is turning off the settings flags `push.*` and `email.gmailDrafts`, which needs no schema change.
2. Level 2 is a down script. It drops the new triggers, policies and RPC, and maps rows in the new statuses to `draft`, keeping the old status in `meta.rolled_back_from`. It then restores the old status check. It leaves the new columns and tables in place, because they are harmless and archived, not deleted.
3. Put the old `Code.gs` back and run `install`.

### Test plan hooks (tester)
- **Core vectors:**
  - every (state, event) pair of `nextOutboxStatus`
  - `matchSent` for one, none, ambiguous, a Re: prefix and a different thread
  - `normSubject`
  - all three time zones
- **RLS:**
  - tenant A cannot read B's subscriptions, notifications or outbox
  - a user cannot read another user's subscription
  - anon gets nothing
  - `authenticated` cannot set `gmail_draft_id`, cannot move to an illegal state, and staff cannot send
- **Repeat runs:** run `outboxTick` 3 times on the live test tenant and see that rows, drafts and audit rows do not change after run 1. Run `pullInbox` 3 times and see one notification and one push.
- **Crash injection:** throw after `createDraft` (expect the draft to be adopted, not duplicated) and after `draft.send()` (expect it detected, not sent twice).
- **Guard:** delete 6 drafts and see that nothing changes and `outbox.guard` is written.
- **Devices (real):**
  - Android Chrome: install, permission, push while closed, click deep link
  - iPhone on iOS 17 or later: Add to Home Screen, OTP login, push, click
  - in-tab Safari shows the install steps

## Ordered implementation tasks (developer)
1. Spike, half a day: `web-push` on the Supabase Edge runtime and one manual push to a real Android phone and iPhone. Go/no-go for the fallback library.
2. iOS-safe login: add 6-digit OTP entry next to the magic link.
3. Manifest fixes, `_headers` and a hand-written `sw.js` (shell, push, click), registered in production only.
4. Migration 09, RLS tests, `pwa.ts`, the install and permission cards, and the Settings toggle and test alert.
5. Edge Function `push-dispatch`, the secrets set as in A.4, and the bridge calls plus the hourly sweep.
6. Core `outbox.ts` (types, `nextOutboxStatus`, `matchSent`, `normSubject`) with the shared vector file.
7. Migration 10 with the transition-guard trigger, column grants and RLS tests. Re-test the existing reminder approve and cancel.
8. Bridge `outboxTick` B1: lock, create or adopt, send, detect, mark-missing, guard, cancel-delete, `quote_requests.sent_at`, audit rows. Add `appsscript.json` with pinned scopes and update the README.
9. App B1: "Create Gmail drafts" in the Quote dialog, an outbox list with status pills, Send and Undo, Mark as sent via Gmail, Recreate and Cancel, and the sandboxed preview.
10. Notification triggers for `draft_missing`, conflict and the unconfirmed mark.
11. B2 (only after the owner uses B1 for two weeks): app edit of an existing draft, push via `update`, conflict UI.
12. Write ADRs:
    - `docs/adr/0001-push-via-supabase-edge-function.md`, including the injected service-role key deviation
    - `0002-hand-written-service-worker.md`
    - `0003-gmail-drafts-as-source-of-truth.md`

## Risks
1. **iOS push is fragile:** it needs an install, can be revoked silently, and the magic link lands in Safari. Mitigations are OTP login, resubscribe on open, and the Today list staying the source of truth.
2. **The Edge Function runtime holds the service-role key**, injected by Supabase. Security must accept that, or require a narrow `security definer` RPC set and an anon-key client instead.
3. **Sent detection can misfire** (same subject resent, or a thread split by Gmail). It is never auto-marked when ambiguous, and the manual button plus the audit trail cover it.
4. **Apps Script quotas:** 90 minutes a day of trigger runtime and 100 recipients a day on consumer accounts. The tick returns early when there is nothing to do, and quota errors show in the app.
5. **Gmail rewrites HTML on save**, so hashes must be taken from read-back content, or every run will see a fake "Gmail edit".
6. **Overlapping triggers** existed before this work. The script lock is a fix to the existing bridge too.
7. **Scope creep in B2** (two-way editing): it is deliberately deferred.
8. **Customer PO leaking to vendors** if someone "helpfully" attaches the inbound PDF. A code review rule: vendor outbox `attachment_paths` must never start with `<tenant>/inbox/`.
