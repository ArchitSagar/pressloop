# PressLoop visual direction

Who it is for: the owner of a print and packaging business who lives in Excel and checks the app on a phone between calls. The question that matters most every morning is "what is late, by how much, and why".

## What we took from each reference

| Reference | What we took | Where it shows |
|---|---|---|
| Linear, design refresh (linear.app/now/behind-the-latest-design-refresh) | Warmer, less saturated greys. A sidebar a few notches dimmer than the content. Fewer, softer separators. Smaller icons and muted inactive text. | `--bg`, `--sunk` sidebar, `.nav a` muted with only the current item lifted |
| Things 3 (design study at blakecrosley.com/guides/design/things) | Separation through whitespace and one faint divider, not boxes. About 95 percent neutral, with colour only where it means something (red only for overdue). A completion tick that fills and then pops in under about 0.2 s. | `.list`, `.dl-list`, `.tk` use dividers only. `--late` is the only red. `.tkstep.just` tick animation |
| Stripe dashboard and Stripe Apps DataTable docs | Numbers right-aligned in tabular figures, quiet uppercase column headers, status as small tinted labels instead of loud badges. | `.tn` and `table` use `tabular-nums`. `th` style. `.pill` set |
| Vercel Geist | A strict token scale: one accent, neutrals doing the work, high-contrast text tokens for light and dark. | Section 1 of `styles.css` |
| Apple HIG, tab bars | Five or fewer tabs, single-word labels, the bar always visible, badges only for things that need attention, respect the safe area. | Phone bar shows Today, POs, Tracker, Inbox, More. Sheet, Vendors, Insights and Settings open from a More sheet. `env(safe-area-inset-*)` on bar, header and sheets |

## Rules

- **Colour.** Warm paper neutrals (`--bg #f5f3ee`, dark `#111315`). One accent, ink teal `--accent` (`#155e57`, dark `#62c3b5`), kept from the logo. Red (`--late`) is only for late. Amber (`--soon`) for due soon and "No reason logged". Done and on hold are neutral grey, not green.
- **Type.** System font. Scale 12, 13, 14, 15, 17, 22, 28, 34. Headings are tight with slightly negative letter-spacing. Every number uses tabular figures so columns line up and counters do not jiggle.
- **Spacing.** 4, 8, 12, 16, 24, 32, 48.
- **Boxes.** A card is only for a distinct object you can open or act on as a whole: a PO, an email to review, a dialog. Page sections are flat with a rule above. Lists use dividers. KPIs are a hairline grid, not five cards.
- **Depth.** `--sh-1` on controls and cards, `--sh-2` on hover for things that open, `--sh-pop` for popovers, dialogs and toasts.
- **Motion.** See `docs/design/motion-audit.md`. Transform and opacity only. Enter and exit ease-out under 300 ms (exits about 20% faster), on-screen moves ease-in-out, hover and colour `ease`. Press is scale(0.97) on controls. Popovers grow from their trigger, dialogs and their backdrop share timing in and out, bottom sheets slide up on phones. Nothing animates that is seen 100+ times a day: tab switches, keyboard focus, list row hover, and tracker ticks (a 100 ms opacity settle only). Row stagger and the count-up play only on the first load of a session. Hover lives inside `(hover:hover) and (pointer:fine)`. With `prefers-reduced-motion: reduce` every animation and transition is off.
- **Touch.** 44px minimum on coarse pointers for every control, chip and link. The phone tab bar items are 54px tall.
- **Focus.** 2px ring in the accent with 2px offset. Fields get an accent border and soft ring.

## Delays on Today

Purpose: show every late item, worst first, with the reason, in one list, and let the owner act in one tap.

- Header: total late items, worst delay in days with the item, and a count per reason (tap to filter). "No reason logged" is amber with a dashed border so it reads as a job to do.
- Filters: All, Cartons, Labels, vendor, reason. On phones the reason filter is the chip row only, to save height.
- Row: days late is the biggest thing on the row (30px, red). Then item code and short description, then PO, vendor, due date and type, then where it is stuck and the latest logged reason. With no reason: "No reason logged" and an Add reason link that saves a reason without moving the date.
- Actions: Chase vendor (or Chase Biodeal when artwork is missing) and Change date. On phones they sit under the row at half width each.
- States: hover lifts a red marker on the left edge; focus within does the same. Empty: "Nothing is late today" with a check. Filtered to nothing: message plus Clear filters. More than 8: Show all.
- The Tracker's Late filter shows a link to this list.
