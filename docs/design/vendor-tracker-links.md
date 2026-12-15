# Design: vendor tracker by email and WhatsApp (tap-to-confirm links)

Status: proposed, 2026-12-15. Gates: security, lawyer (new outbound message, vendor phone number), operations, designer.

## Goal
Each vendor gets one email (or one WhatsApp message) listing their open items. Under each item is one large link, "Mark <next step> done". The vendor taps it in the mail or chat and confirms on a plain page. The step is recorded with the server date. A vendor cannot pick a date and cannot undo.

## Flow
1. Arjun opens a vendor (Vendors page, or Tracker with a vendor filter) and taps **Send tracker**. The app creates one token per open item (its next step), stores only the SHA-256 hash, and queues the email as a Gmail draft (Part B1). Arjun reviews and taps send himself.
2. **Share on WhatsApp** creates one `session` token for the vendor and builds `https://<app>/v/<token>`. It calls `navigator.share`, or opens `wa.me/<vendor phone>?text=<short message + that one link>`. Arjun taps send himself. This is the personal WhatsApp app, not the Business API.
3. The link opens the SPA route `/v/<token>`. The page calls the Edge Function `vendor-step` with `POST {action:'view'}`. It shows "Confirm: <item code>, <step> done?" and one Confirm button. **Opening the link records nothing.**
4. Confirm sends `POST {action:'confirm'}`. The function records the step and replies. The vendor sees "Recorded on <date>".
5. Arjun gets a `vendor_step` push (Part A queue) and the Tracker shows the date.

Edge Functions cannot serve HTML, so the page is a route of the existing SPA (Workers `single-page-application` fallback already serves `index.html` for `/v/*`). The route renders before login and loads no tenant data.

## Why GET records nothing
Mail scanners, link previewers and WhatsApp link unfurlers fetch every URL. A GET that recorded a step would tick boxes nobody tapped. The link therefore only loads the app shell. Recording needs a deliberate POST from a button.

## Token rules
- 128 random bits from `crypto.getRandomValues`, base64url (22 characters). The app computes SHA-256 and inserts only the hash into `vendor_step_tokens`. The raw token exists in the email or message and, for email drafts, in `email_outbox.body_html` (tenant-scoped by RLS, and the link dies after 14 days).
- `step` tokens are scoped to one tenant, vendor, item and step, and are single use. `session` tokens are scoped to one vendor, expire the same way and are reusable, but each confirm still has to be the item's **next** step.
- Expiry 14 days from creation. Nothing is deleted; `used_at` marks use.
- Lookup is by hash equality in Postgres (unique index), then a constant-time comparison of the stored and computed hash in the function. A wrong token returns the same "link not valid" as an unknown one.
- Rate limit: 30 requests a minute per client address and per token hash, kept in memory per function instance (best effort). The real protection is 128-bit entropy.
- CORS: only the app origin (`APP_ORIGIN` secret).

## Recording rules (SQL function `vendor_step_commit`, atomic)
1. Lock the token row. Unknown, expired, or (for `step` tokens) used: refuse.
2. The item must still be assigned to the token's vendor, in production and not delivered.
3. Steps are ordered by the tenant's configured list. Cartons: Paper OK, Printed, Drip off/UV, Cutting, Pasting, Dispatch. Labels: Printed only. All earlier steps must be done.
4. An already-done step is not changed (replay is harmless). A `step` token is still spent.
5. Insert `item_steps` with `done_at = now()` and `done_by = 'vendor-portal'`. The date shown is `now()` in Asia/Kolkata. The vendor supplies no date.
6. Mark the token used, write `audit_log` (`vendor.step`) and queue the `vendor_step` notification (dedupe key `vstep:<item>:<step>`), all in one transaction.
There is no undo for a vendor. Arjun can still untick a step in the Tracker.

## What is never shown
No customer name, no PO number, no rates. The page and email show the item code, product text (the same text already sent in quote emails), quantity, due date and the vendor's own name.

## Failure cases
Expired or used link: "This link has finished. Ask Arjun Print and Pack for a new one." Out of order: "Earlier steps are not done yet." Network error: Confirm stays available and nothing is recorded twice (the commit is idempotent). Scanner prefetch: harmless.

## Open points for the owner
- WhatsApp numbers are personal data; send only to vendors who agreed (lawyer gate).
- Vendor phone is stored as digits with country code (`919876543210`).
- Chained links (the confirmation page offering the next step) are not built; a fresh email or WhatsApp share carries the new next steps.
