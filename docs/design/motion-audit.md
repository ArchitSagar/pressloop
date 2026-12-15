# PressLoop motion audit

Audited against `.claude/skills/web-animation-design` (SKILL.md and PRACTICAL-TIPS.md) and the impeccable `animate` reference. Scope: `apps/web/src/styles.css`, `ui.tsx` (Num, Dlg, MoreSheet), `tracker.tsx`, `controls.tsx` (Select, date picker), `search.tsx`, `notify.tsx` (install card, notification switches), `outbox.tsx`, `VendorPage.tsx`, the Insights bars in `pages.tsx` and `views.tsx`, and the motion classes in `App.tsx`.

Evidence: `/mnt/project-files/pressloop/pwa-pass/motion/` (`before/`, `after/`, with `strips/` filmstrips at 360 px and 1280 px, light and dark, and `report.json` listing every running animation per step). Impeccable `motion-capture` runs for the dialog open, dialog close and vendor popover, normal and reduced, are in `motion/impeccable/`.

## Motion thesis

- **Focal moment:** none on purpose. This is a work tool opened many times a day. The one place motion carries meaning is the first load of a session (rows settle in, the late count counts up), and the vendor's "recorded" confirmation on `/v/<token>`, which is a rare moment for the vendor.
- **Continuity:** dialogs, sheets and popovers enter from where they come from and leave faster than they came.
- **Feedback:** press scale on controls; a 100 ms opacity settle on a tracker tick; a delayed "Saving" pill that only shows when a save takes longer than 400 ms.
- **Budget:** transform and opacity only. No animation on anything used 100+ times a day.

## Tokens

| Token | Value | Use |
|---|---|---|
| `--d-press` | 120 ms | `:active` scale |
| `--d-hover` | 150 ms | hover and colour changes |
| `--d-pop` / `--d-pop-out` | 160 / 130 ms | popovers, date picker, chevron |
| `--d-enter` / `--d-exit` | 220 / 180 ms | dialogs, sheets, toast (exit is about 20% faster) |
| `--d-move` | 180 ms | switches, first-load row rise |
| `--ease-out` | `cubic-bezier(.23,1,.32,1)` | anything entering or leaving |
| `--ease-in-out` | `cubic-bezier(.645,.045,.355,1)` | things on screen that move (switch knob, chevron) |
| `--ease-hover` | `ease` | hover and colour |

The old `--d1/--d2/--d3`, `--ease` (`.2,.8,.2,1` used for everything) and `--spring` (overshoot `1.4`) are gone.

## Before and after

| Before | After |
|---|---|
| One curve, `cubic-bezier(.2,.8,.2,1)`, for enter, exit, hover, colour and movement | `--ease-out` for enter and exit, `--ease-in-out` for on-screen movement, `ease` for hover and colour |
| `--spring` overshoot (`cubic-bezier(.3,1.4,.5,1)`) on the `.sw` knob and the tick pop | Knob: `transform 180ms var(--ease-in-out)`. Spring token removed |
| `.dl-row,.todo,.vrow,.tkc,.pocard` rise and stagger on every mount: every tab switch back to Today, every filter change | Stagger only under `.app.intro`, set for 900 ms on the first load of a browser session (`sessionStorage`). Reload, tab switch and filter change: no animation (`report.json` "reload same session" and "tab-switch" are empty) |
| `.icard` (install card) rises on every Today visit | Rises only in the first-load intro. Dismiss plays `exit` (scale .95 + fade, 180 ms ease-out) then unmounts |
| `Num` counts up from 0 on every mount, `setState` on every frame (about 13 React renders per count) | Counts from 0 only during the first-load intro; later mounts show the value at once; a changed value animates 220 ms ease-out cubic. Frames write `textContent` through a ref, no re-renders |
| Nav: `background-color`/`color` transition on tab switch, icon nudges `translateX(1px)` on hover, icon `scale(.92)` on press, phone pill `background-color` transition 180 ms | Nav state changes are instant. No nudge, no press scale, no pill fade (used 100+ times a day) |
| `.dl-row::before` marker `transform:scaleY(0→1)` 180 ms on hover and on `:focus-within` | Marker shows instantly (`opacity:0→1`, no transition). Keyboard focus movement is never animated |
| `.dl-row:hover` background transition 120 ms; `.dl-code` underline colour transition; `table.sheet tr:hover` | List row hover is instant and lives inside the hover media query |
| `input`, `textarea`, `.field` `border-color`/`box-shadow` transition on focus | No transition on focus rings or borders (keyboard focus moves 100+ times a day). `.field` keeps `:active scale(.97)` |
| Tracker tick: `tick-pop` scale .85 → 1.12 → 1 with spring, `tick-in` scale .4 + rotate -12deg, 180 ms colour fade on `.cbx`, `.tkstep:active scale(.97)` | `tick-in`: `opacity .35 → 1` over 100 ms ease-out on the check only. No scale, no rotate, no colour fade, no press scale |
| Insights bars: `width: n%` inline, `grow-x` from `scaleX(0)` to `scaleX(1)` of that width; `views.tsx` bars `width:%` with no animation; `min-width:2px` | `width:100%` with `transform:scaleX(var(--k))`; `grow-x` from `scaleX(0)` to the inline `--k`, 220 ms ease-out. No width animated anywhere |
| `.pop` (Select) `pop-in` translateY(-4px) scale(.98), `transform-origin:top` | `pop-in` from `scale(.95)` + opacity 0, 160 ms ease-out, `transform-origin` set from the trigger: trigger centre x, top edge (or bottom edge when the list opens upward) via `--origin` |
| Chevron rotate 180 ms vs popover 160 ms (chevron outlasted the list) | Chevron 160 ms `--ease-in-out`, paired with the popover |
| `.cal` date picker `rise` translateY(4px) | `pop-in` from `scale(.95)`, 160 ms ease-out, origin top left (under its trigger) |
| `.gspanel` desktop search `pop-in` on every focus and on Ctrl K | No animation: it opens from the keyboard and from focus |
| `dialog[open]` `dlg-in` translateY(8px) scale(.985); no exit (unmount) | `dlg-in` from `translateY(8px) scale(.95)` + opacity 0, 220 ms ease-out; `dlg-out` 180 ms ease-out on Close, Esc and backdrop click (`exitThen` in `ui.tsx`) |
| Backdrop fades in, never out | Backdrop `fade-in` 220 ms and `fade-out` 180 ms, the same curve and duration as its dialog (paired) |
| Phone bottom sheet slides in, vanishes on close | `sheet-in` 220 ms, `sheet-out` 180 ms, both ease-out, paired with the backdrop. Also for the More sheet and the phone search sheet |
| Toast `toast-in` translate(-50%,8px), then disappears at 6.5 s; a second message reused the node and did not replay | `toast-in` from `scale(.95)` + opacity 0, 220 ms; `toast-out` 180 ms at 6.3 s; keyed by text in `App.tsx` so each message replays |
| `.busy` "Saving" pill slides in on every save, including saves under 100 ms | Opacity fade 160 ms after a 400 ms delay: quick saves never flash it |
| `.btn:active scale(.97)`, but `.ib .92`, `.chip .96`, `.rchip .96`, `.day .92`, `.bs-list a .98`, `.pocard .99` | `scale(.97)` on every control: `.btn`, `.ib`, `.chip`, `.rchip`, `.day`, `.field`, `.seg button`, `.cbar`, `.bs-list a`, `.pocard`, `.kpi b`, `.vp-btn` |
| `.pocard:hover` `translateY(-1px)` and a `box-shadow` transition (paint) on the card itself | Card never moves on hover. A `::after` layer holding `--sh-2` fades `opacity` 150 ms `ease` |
| Every `:hover` rule (about 30) applied on touch, so taps left stuck hover states; phone overrides patched some back | All hover rules live in one `@media (hover:hover) and (pointer:fine)` block. The narrow-window mouse case has its own `max-width:820px` override |
| `.vp-btn:hover{filter:brightness(1.08)}`; no press feedback on the vendor confirm button | Hover `background-color` 150 ms `ease` (in the hover query), `:active scale(.97)` 120 ms ease-out |
| Vendor "recorded" message appears with no transition | `enter` (scale .95 + fade) 220 ms ease-out, origin top left |
| `.nsw` knob `transform` with the generic curve; track colour 120 ms | Knob 180 ms `--ease-in-out` (on-screen move), track colour 180 ms `ease`, so both finish together |
| `.link` and `.dl-code` grew to 44 px min-height on coarse pointers (changing layout); toast action 36 px | 44 px hit area through a centred `::after` (`max(100%,44px)`) on `.link`, `.dl-code` and the toast button; visual size unchanged |
| Reduced motion: `*{animation-duration:1ms!important;transition-duration:1ms!important}`; spinner slowed to 2.4 s with `!important` | One block at the end of the file that names every animated selector with `animation:none` and every transitioned selector with `transition:none`. No `!important`. Shimmer hidden, spinner static next to its "Saving" text, dialogs and sheets appear and leave at once (`exitThen` skips the wait) |
| Outbox list, Gmail draft dialog, tracker-link dialog | No motion of their own; they inherit button press and the dialog enter/exit. Nothing to change |

## Kept on purpose

- Skeleton shimmer (1.3 s loop) and the spinner (0.8 s linear): loading indicators, constant motion, off with reduced motion.
- `.btn` icon nudges on hover (arrow 2 px, bell tilt): small, on a child element, hover-only.
- Insights bars `grow-x` from `scaleX(0)`: a data reveal on a page opened a few times a week. The scale(.95) rule is for elements appearing, not for values growing from zero.
- `.pocard:active scale(.97)` on a 540 px card: matches every other control, as asked. If it reads as too much on desktop, `.985` is the only value worth trying.

## Not covered

- Footer buttons that close a dialog by unmounting it (Save, Cancel inside some dialogs call `c.dlg(null)` directly) close instantly. Close, Esc and backdrop click play the exit.
- Impeccable's `motion-capture` does not scrub JS timers, so its dialog-close capture shows the dialog gone by frame 2 and flags `entrance-replay` on the exit animation; the frame grabs in `after/strips/dialog-close-*` (WAAPI scrubbed) show the 60 ms and 120 ms exit frames.
- The `.dl-row::before` left marker is a "bar down one side" that the impeccable craft floor discourages. It is a visual-direction decision, outside this motion pass.

## Verification

- `scrollWidth <= innerWidth` at 360 and 1280, light and dark, normal and reduced motion: all equal.
- Console: no errors or warnings in any run.
- Reduced motion (`reducedMotion: 'reduce'`): zero running animations on first load and on dialog open, at 360 and 1280.
- `npm test` (318 passed), `npm run typecheck`, `npm run typecheck -w @pressloop/web`, `npm run build -w @pressloop/web` all pass.
