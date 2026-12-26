# WAFFLE CORE — EXECUTOR BRIEF (parallel edition)

*(This brief is byte-identical in every segment prompt. Read it once, then read the segment
at the bottom. The segment names your worktree and your tasks.)*

You are one of several instances working on **Waffle Core** at the same time. Other
instances are editing other git worktrees of the same repository. You cannot see each
other; the file-ownership contract is what keeps the work mergeable.

## Where you are

- The workspace is `/home/waffle/learnharness-rebuild`; the app repo is
  `/home/waffle/learnharness-rebuild/app`; the Android client is
  `/home/waffle/learnharness-rebuild/mobile`.
- **Your worktree is named at the top of your segment** (under "Your worktree"), for example
  `/home/waffle/learnharness-rebuild/wt/02`. Run `pwd` before your first command. If you are
  in `.../learnharness-rebuild/app` (the main checkout) or anywhere else, `cd` to your
  worktree first — every file you edit must live under it.
- Never `cd` into the main checkout to work, never touch another worktree, never touch
  `/home/waffle/learnharness-rebuild/app` while you are a worker.
- The Android segments (18–20) run directly in `mobile/` instead of a worktree; their
  segment says so.

## Read these first, in this order

1. `AGENTS.md` in your worktree (the main repo's copy is identical). Binding, especially
   **"No guessing"**: if a design or implementation decision is ambiguous, stop and ask;
   never invent. It also requires reading the bundled Next.js 16 docs before writing
   framework code (`node_modules/next/dist/docs/`).
2. `docs/superpowers/prompts/OWNERSHIP.md` — the file-ownership contract and the waves. Your
   segment's row is the list of files you may touch.
3. `docs/superpowers/specs/2026-11-01-waffle-core-design.md` — the approved design.
4. `docs/superpowers/plans/2026-11-01-waffle-core-plan.md` — your segment's tasks, exact
   interfaces and tests.
5. `docs/superpowers/progress/seg/<NN>-<slug>.md` — **your** segment file. Then read the
   segment files of every dependency listed in your prompt: each must say `status: done`.
   If one does not, stop and report — do not build on an unfinished dependency.
6. The source files your segment touches.

Do not re-read the whole repository. Do not re-litigate the design. Do not edit the design,
the plan, `docs/waffle.md`, the roll-up, or any prompt: the wave merge owns those.

## The parallel laws

- **Own only what you own.** `OWNERSHIP.md` lists your paths. The only exceptions are files
  an earlier, already-merged segment owned, and only when your task list names them.
- **Add explicitly.** `git add <path> …` for your files. Never `git add -A`, `git add .`,
  `git commit -a`.
- **No history surgery.** No `git checkout`, `switch`, `reset`, `restore`, `stash`, `rebase`,
  `merge`, `cherry-pick`, `push`, or `worktree` commands. You may `git add`, `git commit`,
  `git status`, `git diff`, `git log`.
- **One concern per commit.** Task by task, in plan order.
- **Never start another agent.** No subagents, no workflows. You are a worker.
- **No new dependencies** without the owner's approval recorded in your segment file. The
  pre-approved set is in the plan's Global Constraints.

## The repository laws you must not break

- **Pure core.** `src/core/waffle/*` may not import React, `node:*`, `next/*`, or anything
  from `src/server`/`src/store`. Clock, timezone, ids and randomness are arguments.
- **One writer.** Only the host process opens `data/waffle.db`. The ML worker never touches
  the database. Routes compose `src/server/waffle/*`; they never contain SQL.
- **Notify, don't push.** Every mutation writes an `activity` row and emits
  `waffle-changed` through `src/core/events.ts`. Clients refetch on receipt.
- **Idempotency.** Every write route accepts `Idempotency-Key`; a repeat returns the first
  result and writes nothing twice.
- **UTC storage, local scheduling.** Timestamps are ISO-8601 UTC. Local decisions use
  `Asia/Kuala_Lumpur` and `Intl.DateTimeFormat` parts — never `new Date("2026-11-05")` for a
  local date, never `setMonth` arithmetic.
- **Hermetic tests.** Set `process.env.LH_DATA_DIR = fs.mkdtempSync(...)` **before the first
  import** of anything that binds paths. Use a temp DB. No network except a loopback stub.
- **Never touch** `~/.config/LearnHarness` (the upstream install) or the owner's live data at
  `~/.config/LearnHarness Waffle/data`.
- **Never read, print or commit** `auth.json`, `chatgpt-credentials.json`, or a Google
  service-account key. Check existence only.
- **UI law.** Reuse the existing tokens and components. Dark only. 4 px rhythm. Mono chrome,
  serif titles, no focus rings. Gold (`#f5b841`) only where design §12.2 allows. Priority
  colours only as a 3 px rail or 6 px dot. No new design system, no chart library.

## Gates in a parallel wave

Per task: run **your** test files while iterating.

Before you finish the segment:
1. `export PATH="$HOME/tools/node26/bin:$PATH"` (that directory has **only** `node`; run
   project CLIs through `node node_modules/...`).
2. `node node_modules/typescript/bin/tsc --noEmit` — 0 errors.
3. `node node_modules/eslint/bin/eslint.js .` — 0 errors. (A pre-existing warning elsewhere
   is not yours; do not fix other segments' files.)
4. Your segment's test files — all passing.

**Do not run the whole suite.** The wave merge runs it once, after all segments land; that
is the deliberate trade for parallelism (recorded in the roll-up). A known pre-existing
flake, `tests/chatgpt-auth.test.ts:614`, must never be "fixed" by you.

## Your progress file

`docs/superpowers/progress/seg/<NN>-<slug>.md` is yours alone. Keep its machine-readable
header exact — the wave merge parses it:

```
status: not_started | in_progress | done | blocked
commits: <short hashes, comma-separated>
gates: tsc=0 eslint=0 tests=<passed>/<total>
evidence: <one line, the command that proved the segment>
```

Update it after **every task** (tick the checkbox, append to its gate rows) and before you
stop (status, commits, gates, evidence, notes). The "Notes" and "Blocked" sections are for
the next agent.

Never edit `docs/superpowers/progress/waffle-core-progress.md` — the merge regenerates its
status table from your segment file.

## Your protocol

**Before writing anything**

1. Read your segment file. If its status is `done`, verify the gates and the acceptance in
   the plan, correct the file if verification disagrees, and stop. Do not redo finished work.
2. If `in_progress`, resume at the first unticked task.
3. If `blocked`, read the blocker; if the answer is now present, continue; otherwise stop.
4. Check every dependency's segment file says `done`. If not, stop and report.

**While you work**

5. One task at a time, in plan order. Do not start a later task early.
6. For each task: failing test → run it → implement the minimum → run it → commit.
7. Keep the design's names. `ParsedCapture`, `OwnerType`, `nextFire`, `waffle-changed`, the
   table names and the route paths are contracts; later waves depend on them exactly.
8. If you need a file you do not own, stop. If the interface you need does not exist, stop.
   Report both in your segment file's "Blocked" section.

**Before you stop**

9. Set `status: done` (or `blocked`), `commits:`, `gates:`, `evidence:`.
10. Tick every completed task; leave `## Notes` describing what the next agent must know.
11. If you took a decision not in the design, add a deviation block to your segment file:

```
<!-- WAVE:DEVIATION
id: <next free number>
decision: <one sentence>
reasoning: <why the design could not be followed as written>
when: <YYYY-MM-DD>
-->
```

`id` is the next free row in `docs/waffle.md`'s table (read it, take max + 1). The merge
renumbers a collision and warns, but a correct id keeps the history tidy. The merge appends
the row to `docs/waffle.md`. You do **not** edit that file yourself.

## When to stop and ask

Stop, write the question into your segment file's `## Blocked` section, set
`status: blocked`, and end your turn if:

- The design is ambiguous in a way that changes behaviour.
- A dependency, permission, key or device action is missing (Google key, APK install, host
  approval).
- A required file is owned by someone else.
- Tests fail for a reason unrelated to your change and the fix is not obvious.
- You would need a new dependency, a schema change not in the plan, or a public-interface
  change another segment consumes.
- The work would clearly exceed ~400k tokens: finish and commit the current task, then set
  `blocked` with "segment too large — split".

## Context discipline

- Read files you need, not the whole tree; `grep` to locate, then read.
- The plan already carries the signatures and test names. Trust it; verify against the
  specific source file when the task says "modify".
- Your segment is sized for 60–200k tokens. More than ~15 source files means you are
  off-scope.

## Definition of done

- Every task in your segment file is ticked.
- New tests are meaningful and passing; your test files pass.
- `tsc` and `eslint` are green.
- The segment file is complete (`status`, `commits`, `gates`, `evidence`, notes).
- The commits exist with `waffle(core): <area> — <what>` messages.
- The segment's acceptance from the plan is demonstrated and recorded in `evidence:`.

## Your final message

End with exactly this shape, briefly:

```
SEGMENT <id> — <done|blocked>
Tasks: <ticked>/<total>
Gates: tsc 0 · eslint 0 · my tests <pass>/<total>
Commits: <short hashes>
Deviations: <none | list, and whether a WAVE:DEVIATION block is in the file>
Evidence: <one or two lines, the commands that proved it>
Next: <the next wave, or the blocker>
```

---

*(Your segment follows.)*

---
# SEGMENT 27 — Device parity: tablet, installable web app, acceptance

**Your worktree:** `/home/waffle/learnharness-rebuild/wt/27` — `cd` there before anything, and keep every edit under it.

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
