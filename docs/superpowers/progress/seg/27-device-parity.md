# Segment 27 — Device parity: tablet, installable web app, acceptance

status: done
commits: 78bb0f6, fdaeed5, 5ea172e, 32d491e
gates: tsc=0 eslint=0 tests=51/51 (tablet 10, pwa 9, pairing-help 6, device-acceptance 11, board-view 15)
evidence: NODE_ENV=test node node_modules/tsx/dist/cli.mjs --test tests/waffle-tablet.test.tsx tests/waffle-pwa.test.ts tests/waffle-pairing-help.test.tsx tests/device-acceptance.test.ts tests/board-view.test.tsx → 51 pass · node node_modules/typescript/bin/tsc --noEmit → 0 · node node_modules/eslint/bin/eslint.js . → 0 · live: node scripts/device-acceptance.mjs --base http://127.0.0.1:3451 --secret "$SECRET" → 14 pass · 0 fail · exit 0 (read-only) and the same with --write-probe → 15 pass · 0 fail · exit 0, against a scratch instance (.next/standalone server.js spawned with LH_DATA_DIR=$(mktemp -d), an empty LH_AUTH_FILE, LH_DESKTOP_SERVER=1, LH_DESKTOP_API_SECRET=<fresh 96-hex>, PORT=3451; server killed after; probe rows printed for hand cleanup, nothing deleted)

## Tasks

- [x] 27.1 Tablet layout and touch pass
- [x] 27.2 Installable web app (the tablet's "app")
- [x] 27.3 Pairing that names the device
- [x] 27.4 One acceptance script for all three devices

## Notes

- 27.1: the previous agent's uncommitted work was kept and finished (sidebar
  rail/dock at `SIDEBAR_DOCKED_MIN = 1024`, `WaffleRail`, board long-press,
  capture sheet 80dvh/640px). The touch-target pass (`pointer-coarse:*`)
  was extended to the files the brief names that it had not covered:
  entry-drawer, task-drawer, search-bar, search-results, today-view,
  app/tasks/page.tsx. `app/page.tsx` / `app/inbox/page.tsx` /
  `app/memory/page.tsx` needed no edit (thin server shells, no interactive
  elements). `tests/board-view.test.tsx` (segment 10's file) had one render
  pin updated: `touch-none` → `touch-pan-y` + the `data-long-press` pin,
  because 27.1's long-press contract deliberately replaces the old
  never-scroll touch rule; the whole board-view test (15) still passes.
- 27.2: no service worker by design — the law is written in a comment in
  `app/layout.tsx` and pinned by `tests/waffle-pwa.test.ts`. Icons come
  from the ONE artwork (`scripts/make-icons.mjs`, PWA block appended); the
  maskable keeps ≥20% padding (content at 60%). Next 16's `viewport`
  export read from `node_modules/next/dist/docs/…/generate-viewport.md`
  before writing it.
- 27.3: the three device rows live INSIDE the existing "Pair a device"
  settings group (no new section), as `PairDeviceHelp` (presentational, so
  the test drives it directly). `remote-access-url` / `remote-access-token`
  testids kept their names (moved into the help block). The inline pairing
  page no longer redirects on success: it names the paired device and gives
  the install path (standalone-aware), with the name HTML-escaped.
- 27.4: `scripts/device-acceptance.mjs` — pure `buildChecks`/`summarize`/
  `adbCommands` exports, CLI guarded by `import.meta.url`. The
  `remote-access-host-only` check sends `x-lh-forwarded: 1` (the mark the
  listener stamps itself; hand-sent it only denies more, per the route's
  comment), so the 404 contract holds against both origins. The adb pass
  executes each step and prints PASS/FAIL; a missing apk, a missing adb or
  an absent device is SKIP. `next build` (production, for the live
  acceptance run) is NOT committed — `.next/` stays untracked.
- A pre-existing build log the live run surfaced: `next build` prints
  import-trace warnings around `src/store/graph.ts` — present before this
  segment, not ours, build exits 0.

## Blocked

## Deviations

<!-- WAVE:DEVIATION
id: 39
decision: The acceptance matrix's schedule check queries `?from=<now>&to=<now+7d>` and its notifications check queries `?since=<epoch ISO instant>` instead of the brief's bare `schedule` / `notifications?since=0`.
reasoning: The routes' own validation (app/api/waffle/schedule/route.ts, app/api/waffle/notifications/route.ts) returns 400 without those parameters — verified live against a scratch instance, where the literal brief queries failed before the adjustment. The check ids, their order and every other path are exactly the brief's; only the two query shapes follow the shipped route contract.
when: 2026-11-02
-->
