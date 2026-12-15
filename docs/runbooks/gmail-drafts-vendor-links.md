# Runbook: Gmail drafts and vendor tracker links

## Roll out (in this order)
1. Test project first. Apply migrations `..._10_outbox_gmail_drafts.sql` and `..._11_vendor_step_tokens.sql`. Run `tools/rls-check.sql` (it rolls back and leaves no rows). Every line must print `PASS`.
2. Deploy the function: `supabase functions deploy vendor-step --no-verify-jwt`. Set the secret `APP_ORIGIN` to the web app address (no trailing slash): `supabase secrets set APP_ORIGIN=https://...`.
3. Apps Script: add `Drafts.gs`, replace `Code.gs`, run `install` once (see `bridge/README.md`, step 5).
4. Deploy the web app. Workers static assets already serve `index.html` for `/v/<token>`.
5. Try it with a test vendor: Vendors, Send tracker, Make Gmail draft. Check the draft in Gmail, send it to yourself, open the link, confirm that opening it records nothing and that Confirm records one step with today's India date.

## Roll back
- Quote emails: Settings, Vendor email subjects, Quote emails, "Send from the app". No schema change.
- Tracker links: tell vendors the links are paused; set `expires_at = now()` on open rows in `vendor_step_tokens` (hand this statement to the owner, it is an update, not a delete).

## Limits to know
- The bridge runs every 5 minutes, so a draft or a send can take that long. The app says so.
- Links last 14 days and each step link works once. A vendor cannot undo a step; the owner can untick it in Tracker.
- Rate limiting in the function is per running instance (best effort). The protection that matters is the 128-bit token.
- WhatsApp is the owner's normal WhatsApp opened with a prefilled message. Nothing is sent by the app.
