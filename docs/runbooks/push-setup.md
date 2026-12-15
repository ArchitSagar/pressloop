# Push notifications setup

One-time setup, about 20 minutes. Nothing here deletes data. Do the steps in order.

## 1. Generate the keys (trusted computer)
```
node tools/gen-vapid.mjs
```
It prints `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `PUSH_HOOK_SECRET`. Copy them to a password manager. Do not commit them and do not paste them into chat. The public key is public by design. The other two are secret.

## 2. Apply the database migration
Run `supabase/migrations/20261215090000_pressloop_09_push.sql` in the Supabase SQL editor (or `supabase db push`). It only adds two tables and one function.
Check: `select count(*) from push_subscriptions;` returns 0 and does not error.

## 3. Set the Edge Function secrets
```
supabase secrets set \
  VAPID_PUBLIC_KEY=<public> \
  VAPID_PRIVATE_KEY=<private> \
  VAPID_SUBJECT=mailto:<an address you read> \
  PUSH_HOOK_SECRET=<secret>
```
`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase. Do not set them.

## 4. Deploy the function
From the repository root (the function imports `packages/core/src/push.ts`, so deploy from the root, not from inside `supabase/functions`):
```
supabase functions deploy push-dispatch --no-verify-jwt
```
`--no-verify-jwt` is required: the function checks `x-push-secret` (bridge) or the user's JWT (test button) itself.
Check with no secret: `curl -i -X POST https://<project>.supabase.co/functions/v1/push-dispatch` must answer 401.

## 5. Web app build variable
In the Cloudflare build settings add `VITE_VAPID_PUBLIC_KEY=<public>` (next to the existing `VITE_SUPABASE_*` values), then redeploy. Never put the private key here.

## 6. Email sign-in code (needed for iPhone)
Supabase dashboard, Authentication, Email Templates, "Magic Link". Make the body also show the code, for example:
```
<p><a href="{{ .ConfirmationURL }}">Sign in to PressLoop</a></p>
<p>Or type this code in the app: <b>{{ .Token }}</b></p>
```
Authentication, Providers, Email: set "Email OTP Length" to 6.

## 7. Apps Script properties
In the bridge project, Project Settings, Script Properties, add `PUSH_HOOK_SECRET` (same value as step 3). Add `bridge/Push.gs` as a new file. Run once from the editor: `installPushTrigger` (adds an hourly retry sweep; safe to run twice), then `pushSelfTest` (approve the permission prompt).
`Code.gs`, `SheetSync.gs` and `AutoReminders.gs` call `notify(type, title, body, url, dedupeKey)` for each event and `pushSweep()` once at the end of the run.

## 8. Try it on a phone
- Android Chrome: open the site, Settings, Notifications, Turn on alerts, Send test notification.
- iPhone (iOS 16.4 or newer): Safari, Share, Add to Home Screen, Add. Open PressLoop from the new icon, sign in with the 6-digit code, then Settings, Notifications, Turn on alerts. The permission prompt only appears from the Home Screen app.

## Rotating the keys
Run step 1 again, repeat steps 3 and 5. Old devices get a 403/410 and are marked revoked; the app resubscribes on its next open (it notices the new key).

## Switching a kind off
Each device has its own switches (Settings, Notifications). The function skips a kind a device has switched off. A burst of more than 5 pending alerts for one device is sent as a single summary.

## Not verified live (as of this change)
Deploy of the function, the migration on the real project, a real push through FCM or Apple, and the iOS flow. Unit tests and a Chromium service worker test cover the logic and the worker; they do not replace step 8.
