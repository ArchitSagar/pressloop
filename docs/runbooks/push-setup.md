# Push notifications setup

One-time setup, about 20 minutes. Nothing here deletes data. Do the steps in order.

## 1. Generate the keys (trusted computer)
```
node tools/gen-vapid.mjs
```
It prints `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `PUSH_HOOK_SECRET` (32 random bytes). `PUSH_HOOK_SECRET` must be at least 32 bytes: the function refuses to run with a shorter one, and an empty `x-push-secret` header is always a 401. Copy them to a password manager. Do not commit them and do not paste them into chat. The public key is public by design. The other two are secret.

## 2. Apply the database migration
Run `supabase/migrations/20261215090000_pressloop_09_push.sql` in the Supabase SQL editor (or `supabase db push`). It adds two tables, three functions and one trigger on `tenant_members`; it changes and deletes nothing. It limits what a device row may contain: the endpoint must be https on a real push host (`fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.push.apple.com`, `*.notify.windows.com`), and notification links must be plain paths on this site.
Check: `select count(*) from push_subscriptions;` returns 0 and does not error.

## 3. Set the Edge Function secrets
```
supabase secrets set \
  VAPID_PUBLIC_KEY=<public> \
  VAPID_PRIVATE_KEY=<private> \
  VAPID_SUBJECT=mailto:<an address you read> \
  PUSH_HOOK_SECRET=<secret> \
  APP_ORIGIN=<web app address, no trailing slash, for example https://pressloop.example.workers.dev>
```
`APP_ORIGIN` is the only website allowed to call the function from a browser (the Settings test button). The bridge needs no CORS.
`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase. Do not set them.

## 4. Deploy the function
From the repository root (the function imports `packages/core/src/push.ts`, so deploy from the root, not from inside `supabase/functions`):
```
supabase functions deploy push-dispatch --no-verify-jwt
```
`--no-verify-jwt` is required: the function checks `x-push-secret` (bridge) or the user's JWT (test button) itself.
Check with no secret: `curl -i -X POST https://<project>.supabase.co/functions/v1/push-dispatch` must answer 401. So must `-H 'x-push-secret:'` (empty) and a wrong secret. A browser request from any other origin gets no CORS headers.

## 5. Web app build variable
In the Cloudflare build settings add `VITE_VAPID_PUBLIC_KEY=<public>` (next to the existing `VITE_SUPABASE_*` values), then redeploy. Never put the private key here.

## 6. Email sign-in code (needed for iPhone)
Supabase dashboard, Authentication, Email Templates, "Magic Link". Make the body also show the code, for example:
```
<p><a href="{{ .ConfirmationURL }}">Sign in to PressLoop</a></p>
<p>Or type this code in the app: <b>{{ .Token }}</b></p>
```
Authentication, Providers, Email: set "Email OTP Length" to 6 and "Email OTP Expiration" to 600 seconds or less (the default is 3600; shorter limits how long a guessed or stolen code is useful).
The app asks for codes with `shouldCreateUser: false`, so a code never creates an account. For the same reason, if you invite everyone by hand, switch off Authentication, Sign In / Providers, "Allow new users to sign up".

## 7. Apps Script properties
In the bridge project, Project Settings, Script Properties, add `PUSH_HOOK_SECRET` (same value as step 3). The bridge sends only this secret to the function; the service key is used only against Supabase's REST API. Add `bridge/Push.gs` as a new file. Run once from the editor: `installPushTrigger` (adds an hourly retry sweep; safe to run twice), then `pushSelfTest` (approve the permission prompt).
`Code.gs`, `SheetSync.gs` and `AutoReminders.gs` call `notify(type, title, body, url, dedupeKey)` for each event and `pushSweep()` once at the end of the run.

## 8. Try it on a phone
- Android Chrome: open the site, Settings, Notifications, Turn on alerts, Send test notification.
- iPhone (iOS 16.4 or newer): Safari, Share, Add to Home Screen, Add. Open PressLoop from the new icon, sign in with the 6-digit code, then Settings, Notifications, Turn on alerts. The permission prompt only appears from the Home Screen app.

## Rotating the keys
Run step 1 again, repeat steps 3 and 5. Old devices get a 403/410 and are marked revoked; the app resubscribes on its next open (it notices the new key).

## Switching a kind off
Each device has its own switches (Settings, Notifications). The function skips a kind a device has switched off. A burst of more than 5 pending alerts for one device is sent as a single summary.

## Security notes
- Web security headers (Content-Security-Policy, nosniff, HSTS, referrer and permissions policy) are in `apps/web/public/_headers` and are served by Cloudflare. The policy names the Supabase project (`kmtzsjlrjfsrbpquyidr`) in `connect-src`: if the project ever changes, change it there too. `frame-src blob:` is needed for the PDF preview in Inbox; the preview of outgoing email is a sandboxed frame that the policy also keeps from loading anything remote.
- To check the headers and the app together: `npm run build -w @pressloop/web`, `node tools/serve-dist.cjs 4175 &`, then `node tools/verify-csp.cjs http://localhost:4175` (`PLAYWRIGHT_PATH` points at a Playwright install).
- A notification that fails 3 times is closed with `push_error = 'gave_up'` and `sent_at` set, so it leaves the queue. Look at them with `select * from notifications where push_error = 'gave_up'` in the SQL editor (members cannot read `push_error`).
- Removing someone from the business (`tenant_members`) revokes their devices at once and the dispatcher only looks at devices of current members.
- Notification links are checked three times: the database (`notifications.url`), the bridge (`isSafeAppPath` in `Push.gs`) and the dispatcher and service worker (URL parser, same origin).

## Not verified live (as of this change)
Deploy of the function, the migration on the real project, a real push through FCM or Apple, and the iOS flow. Unit tests and a Chromium service worker test cover the logic and the worker; they do not replace step 8.

Build marker: push keys configured.
