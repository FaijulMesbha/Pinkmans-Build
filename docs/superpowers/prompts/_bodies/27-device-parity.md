---
# SEGMENT 27 — Device parity: tablet, installable web app, acceptance

**Prompt id:** `27-device-parity` · **Depends on:** 06, 10, 15, 17, 26 · **Unblocks:** 18 (installing it)
**Estimated work:** ~90k tokens · **Why now:** the three devices the owner uses are the point of
the host. The laptop has the AppImage, the phone gets the APK, and the tablet has neither — it
opens the host in Chrome, and today that is "a web page", not "an app". This segment makes the
tablet a first-class surface and gives every device one acceptance script.

Everything below was checked against `waffle/main` at `e28e307` before this segment was written.

**Your segment file does not exist yet.** Create
`docs/superpowers/progress/seg/27-device-parity.md` with the same header the other segments
use (`status: in_progress`, empty `commits:`/`gates:`/`evidence:`, the four task checkboxes
below, empty `## Notes` / `## Blocked` / `## Deviations`) **before** 27.1 — the wave merge
refuses to finish without it.

## Your tasks

### 27.1 — tablet layout and touch pass

**Modify:** `app/globals.css`, `components/sidebar.tsx`, `components/waffle/nav.tsx`,
`components/waffle/capture-dialog.tsx`, `components/waffle/entry-drawer.tsx`,
`components/waffle/task-drawer.tsx`, `components/waffle/board-view.tsx`,
`components/waffle/search-bar.tsx`, `components/waffle/search-results.tsx`,
`components/waffle/today-view.tsx`, `app/page.tsx`, `app/tasks/page.tsx`, `app/memory/page.tsx`,
`app/inbox/page.tsx`.
**Create:** `tests/waffle-tablet.test.tsx`.

Target device: **Samsung Galaxy Tab S9 Ultra** — 2960×1848 CSS px at ~1.5 dpr, both
orientations; check 1848×2960 (portrait), 1280×800 (small laptop) and 1024×1366 (iPad-ish).
Rules:

- **No horizontal scroll** at any of the four widths. The AppShell, the Waffle nav block and
  the board's columns must all fit or scroll **inside their own pane**.
- At ≥ 1024 px the sidebar is docked (as today); below 1024 it collapses to the icon rail.
  Verify the existing breakpoint by reading `components/sidebar.tsx` — adjust only if the
  measured behaviour is wrong.
- Every interactive target is **≥ 44×44 CSS px** where the design allows; text rows keep
  their 4 px rhythm and grow their hit area with padding, not font size.
- Nothing is **hover-only**: the board's drag handles, the task row's quick actions and the
  capture button must have a tap/long-press path. A long-press opens the same menu on touch;
  keep mouse hover as-is.
- The capture sheet is `max-height: 80dvh`, scrolls internally, and its textarea is focused
  on open (tablet keyboards are half the screen). The dialog is centred and ≤ 640 px wide.
- Drawers (entry/task) are ≤ 480 px and slide over the content, not push it.
- `dir="auto"` stays on every text field; an Arabic title must not flip the layout.
- Safe-area insets: `padding-bottom: env(safe-area-inset-bottom)` on the fixed capture bar and
  the standalone PWA bottom edge (27.2 adds the viewport meta).

Tests (`tests/waffle-tablet.test.tsx`): render the shell at mocked `innerWidth` 1024 / 1280 /
1848, assert the docked/rail variant; assert the capture dialog's max-height class; assert a
long-press handler exists on the board card. Do not snapshot.

### 27.2 — installable web app (the tablet's "app")

**Create:** `public/manifest.webmanifest`, `public/icons/icon-192.png`,
`public/icons/icon-512.png`, `public/icons/icon-maskable-512.png`.
**Modify:** `app/layout.tsx`, `app/globals.css`, `scripts/make-icons.mjs`,
`tests/waffle-pwa.test.ts`.

- `manifest.webmanifest`: `name` "LearnHarness Waffle", `short_name` "Waffle", `id` "/",
  `start_url` "/", `scope` "/", `display` "standalone", `orientation` "any",
  `background_color` and `theme_color` from the existing dark surface tokens (read
  `globals.css`; do not invent a colour), icons 192/512/maskable, `lang` "en".
- Icons: extend `scripts/make-icons.mjs` (it already renders `build/icon.png`/svg) with a PWA
  block that writes the three files from the same source — no new dependency, no second
  artwork. Maskable icon keeps ≥ 20 % padding.
- `app/layout.tsx`: export `viewport` (`width=device-width, initial-scale=1,
  viewport-fit=cover, themeColor`) and add `manifest: "/manifest.webmanifest"`,
  `appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "Waffle" }` to
  the metadata. Keep the existing fonts and providers untouched.
- **No service worker.** The host is the truth and a cached API is a lie (design §5.1); the
  offline path is the client outbox, not a cache. Write that sentence in a comment in
  `layout.tsx` so the next agent does not "fix" it.
- Test: the manifest parses, has the required keys, the icon files exist and their PNG header
  says 192/512; the layout module exports `viewport` with `viewportFit: "cover"`. Read the
  file, do not import React into the test.

### 27.3 — pairing that names the device

**Modify:** `components/settings/remote-devices-section.tsx`,
`src/server/remote-access.ts` (the inline pairing page only, around line 357),
`tests/waffle-pairing-help.test.tsx`.

- The settings section gains a short "Pair a device" block with three rows — **Phone** (install
  the APK from Settings → About, then paste the URL), **Tablet** (open the pairing URL in
  Chrome, then Chrome's ⋮ → "Install app"), **Laptop** (the AppImage is single-machine; use
  the browser door) — and copy buttons for the URL and the token. Do not add a new section.
- The inline pairing page, after a successful pair, says which device it just paired and, when
  the browser is not standalone, how to install it ("Chrome ⋮ → Install app"); when it is
  standalone, it says "Installed — open from your home screen". Plain HTML, no framework, no
  new file.
- Test: render the settings block, assert the three device rows and that the copy button
  writes the URL to `navigator.clipboard` (mock it).

### 27.4 — one acceptance script for all three devices

**Create:** `scripts/device-acceptance.mjs`, `docs/device-acceptance.md`,
`tests/device-acceptance.test.ts`.

- `scripts/device-acceptance.mjs`: `--base http://host:3081 --secret <host secret>` (or
  `LH_DESKTOP_API_SECRET`), `--read-only` (default) and `--write-probe`. Runs the matrix,
  prints a table, exits non-zero on a failed check, and with `--write-probe` creates one
  entry + one task + one reminder stamped `waffle-acceptance-<epoch>` and prints their ids for
  cleanup. Never deletes anything.
- Matrix: `GET /api/waffle/entries?limit=1`, `tasks?limit=1`, `projects`, `labels`, `views`,
  `schedule`, `notifications?since=0`, `ml/status`, `academic/courses`, `insights`,
  `calendar`, `search?q=كتاب`, `search?q=buku&mode=meaning`; plus the host-only door through
  the listener must return **404** for `/api/remote-access` (the device ledger never leaves
  the host). A check declares `optional: true` when its failure is a missing owner setup
  (models, Google) and the summary lists it as SKIP, not FAIL.
- `--write-probe` additionally POSTs an entry with `Idempotency-Key`, a task with a due date,
  and a reminder, then GETs each back.
- `docs/device-acceptance.md`: the matrix, the manual half (notification rings on the phone,
  share sheet, voice, widget, geofence, camera, tablet rotation), and the command lines for
  laptop / tablet / phone. This is the document the conductor fills at the end.
- `--adb <serial>` (set up by `ZCODE-KIT.md` §5): when passed **and** a `dist-mobile/*.apk`
  exists, drive the phone/tablet as well — `adb install -r`, `pm grant POST_NOTIFICATIONS`,
  `appops set … SCHEDULE_EXACT_ALARM allow`, `dumpsys deviceidle whitelist +…`, force-stop +
  launch, `screencap` into `docs/superpowers/progress/shots/`, then (with `--write-probe`,
  which arms a reminder ~60 s out) `dumpsys notification --noredact` must show the Waffle
  notification; send the share intent with `am start -a android.intent.action.SEND -t
  text/plain --es android.intent.extra.TEXT …`; toggle airplane mode, capture an offline
  item, restore airplane. Every step prints PASS/FAIL, and a missing device is SKIP, not
  FAIL.
- Test: `buildChecks(base)` returns the matrix with stable ids; `summarize(results)` counts
  pass/fail/skip and exits non-zero only on fail; `adbCommands(serial, apk)` returns the
  argv arrays in order. Pure functions exported from the script (guard the CLI part with
  `if (import.meta.url === pathToFileURL(process.argv[1]).href)`).

## Pitfalls

- `next/font/google` runs at build time; do not touch it. The manifest is static in `public/`.
- Next 16's `viewport` export lives beside `metadata` in the same module — read
  `node_modules/next/dist/docs/` before writing it.
- The inline pairing page is a template string with its own CSS; keep it dependency-free and
  under ~200 lines.
- Do not add a service worker, a Workbox dependency, or `next-pwa`. The owner's devices are
  online whenever they are used; the outbox covers the rest.
- The tablet is a *browser* device: cookies are the credential, so the PWA must be installed
  from the **host origin** (after pairing), not from a copied page.

## Acceptance

- 1848×2960 and 2960×1848: no horizontal scrollbar, docked sidebar, capture sheet usable with
  the keyboard open.
- Chrome on the tablet offers "Install app" on the host origin; the installed app opens
  standalone (no URL bar) and still loads data.
- The settings block names the three device types and copies the pairing URL.
- `node scripts/device-acceptance.mjs --base http://127.0.0.1:PORT --secret …` passes
  read-only against a scratch instance; record the exact command in your segment file.
- The `--adb` command builder is covered by a test; do not require a real device to pass the
  segment.
