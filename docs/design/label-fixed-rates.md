# Label orders at fixed rates

Status: built 22 Dec 2026. Owner decision: labels go first, cartons are on hold.

## What it does
1. A PO comes in. Every label is priced from the rate card by paper, size and quantity slab, for both sides.
2. The review shows the rate on the customer's PO next to the card, and names every difference and every label without profit.
3. The vendor gets an email with a purchase order PDF that carries the vendor's rate only.
4. Nothing goes to the customer. Invoices and bill checks are out of scope for now (owner, 22 Dec 2026).

## Rules
- Paper is not written on the PO, so the owner picks it once. It is remembered on the item (`items.label_paper`).
- A size, paper or slab that is not on the card gives no rate and a flag. The app never guesses. The owner can type a rate.
- A slab holds up to its quantity: 7,000 labels use the 10,000 rate. Above the last slab there is no rate.
- A card is refused when a rate rises with quantity or when the customer's rate is not above the vendor's.
- A delivery date the app only estimated is printed as "To confirm".
- A rate can change until the order is sent. After that it is what was agreed.
- Cartons on hold is `settings.labelsOnly` (default on). Cartons stay visible, nothing is sent or reminded for them.

## Privacy
Rates are confidential and live only in the database (`rate_cards`, insert only, owner only). They are never in this repository.
`vendorOrder` in `apps/web/src/labels.tsx` builds the PDF from the vendor's rate only.

## New and repeat labels
A label is a repeat when it was ordered through the app before. Older labels are set to repeat by hand, in the PO review or under Change label details. After the first order the app knows them.
- All repeat: the PDF carries the "ALL REPEAT JOBS" line and the email says the vendor already has the artwork.
- All new: no line. The email says the CDR files were sent and asks for approval before printing. The send dialog reminds the owner to check that the vendor has the files.
- Mixed: two PDFs in one email, one with only the new labels and one with only the repeats (`vendorPos`). Both keep the PO number and have their own totals. Only the repeat one carries the line. File names end in New or Repeat.

The HSN code is kept per label (`items.label_hsn`, migration 14). Empty means the code in Settings. Notes for every label PO email are in Settings, Label orders.

## Which mails are POs
The customer writes from several addresses and also sends other mail. The PDF decides, the sender and the subject are only hints.
- One list: Settings, Client. It is used for reading POs and for writing to the customer. `@company.com` trusts a whole company; public mail services are refused. The bridge reads the list on every run, so no script change is needed. The old Script Property `CUSTOMER_EMAILS` is copied into it once and then ignored.
- Bridge (`pullInbox`): a known sender comes in. A new sender comes in as `unknown` only with a PDF and a PO number with a known start (from Settings and from the POs already in the app). All other mail stays in Gmail and is not copied. The owner's own mail is skipped. One mail that fails is retried and does not stop the others.
- Fake senders: the address is the last `<...>` of From. When Gmail's DMARC check failed, the mail is marked, stays in Spam, and its address cannot be remembered.
- App (`mails.tsx`, `checkPoMail`): reads every PDF. New sender: asks once and remembers the address. A readable document that is not a PO: other mail. A PDF that could not be read (scan, changed layout, failed download) is flagged on Today, never called other mail.
- One mail can carry several POs. It leaves the Inbox when all are created or the owner says it is done.
- A PO that arrives again never makes a second order. `poDiff` compares it with the order as first placed (`ordered_qty`, `original_delivery`) and names every change. The quantity is not compared for orders older than migration 13.

## Writing to the customer
Nothing is sent to the customer by itself. A mail about a PO (missing artwork, rates that differ) answers the mail that PO came in: same Gmail thread, to its sender, with the others in copy. All addresses are shown and can be changed first. If the thread is gone or the mail asks for answers at another address, it goes out as a new mail to the address shown. Addresses read from a PDF are never used. The vendor rate is never part of it.

## Files on emails
The app uploads the PDF to `<tenant>/outgoing/<uuid>/<name>.pdf`, then queues the email. `outboxAttachments` in `bridge/Code.gs` accepts only that path. A file that cannot be read marks the email failed, and nothing is sent. The app then shows it on Today, where the owner checks it and sends it again or puts it aside.
An email that went out but could not be recorded is remembered in Script Properties (`SENT_<id>`), so it is never sent twice.
The app blocks sending until the bridge heartbeat reports `attachments: true`, so an old bridge cannot send an order without its PDF.

## Rollout order
1. Apply migrations 13 and 14. The web app reads the new columns and does not load without them.
2. Push the web app.
3. Paste `Code.gs`, `Drafts.gs` and `AutoReminders.gs` into Apps Script.
4. In Settings, add the rate card, your company details and the delivery details. Add the vendor's address and GSTIN. Under Client, add the addresses that send POs.

## Checks
- `packages/core/test/rates.test.ts`, `poMail.test.ts`, `inbox-bridge.test.ts`, `orderPdf.test.ts`, `attachments-bridge.test.ts`
- `tools/rls-check.sql` (migration 13 part)
- `tools/verify-labels.cjs` (browser, desktop and phone)
