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
# SEGMENT 18 — Android notifications

**Work in:** `/home/waffle/learnharness-rebuild/mobile` (the mobile repo is serial — no worktree).

**Prompt id:** `18-android-notifications` · **Depends on:** 11, 17 · **Unblocks:** 19, 20
**Estimated work:** ~120k tokens · **Plan:** "Segment 18"

## Why

This is the feature the owner asked for first on the phone: reminders that ring on the X200
Pro, at the right second, even with the host off — with Complete and Snooze actions.

## Facts

- `mobile/` is a Capacitor **7.4.4** shell; `www/index.html` is a pairing launcher that
  hands off by top-level navigation to the host.
- Android: `minSdk 26`, `targetSdk 35`, `MainActivity.java`, `usesCleartextTraffic=true`,
  only `INTERNET` permission today.
- Capacitor 7-compatible plugins exist: `@capacitor/local-notifications@7.0.7`,
  `@capacitor/app@7.x`, `@capacitor/preferences@7.x`, `@capacitor/network@7.x`.
  **Do not** jump to Capacitor 8 or 8.x plugins.
- Build: `export PATH="$HOME/tools/node26/bin:$PATH"; cd mobile; npx cap sync android;
  cd android; export JAVA_HOME=$(ls -d ~/tools/jdk-21* | head -1); export ANDROID_HOME=~/Android;
  ./gradlew assembleRelease --no-daemon`.

## Your tasks

### 18.1 — plugins, permissions, channels

**Modify:** `mobile/package.json`, `mobile/android/app/build.gradle`,
`mobile/android/app/src/main/AndroidManifest.xml`,
`mobile/android/app/src/main/java/com/waffle/learnharness/MainActivity.java`.
**Create:** `mobile/android/app/src/main/java/com/waffle/learnharness/Alarms.java`,
`mobile/android/app/src/main/java/com/waffle/learnharness/BootReceiver.java`.

- Permissions: `POST_NOTIFICATIONS`, `SCHEDULE_EXACT_ALARM`, `RECEIVE_BOOT_COMPLETED`,
  `VIBRATE`.
- `BootReceiver` on `BOOT_COMPLETED` → `Alarms.rescheduleAll(context)`.
- Channels: `reminders` (high, vibration, lights off), `due-soon` (default), `capture` (low,
  silent). Created once in `MainActivity.onCreate`.
- `Alarms` is the only place that talks to `LocalNotifications`; keep it in Java to match
  `MainActivity` (no Kotlin plugin needed for this segment).

### 18.2 — schedule pull, local alarms, actions, ack

**Create:** `mobile/www/app/notifications.js`, `mobile/www/app/api.js`.
**Modify:** `mobile/www/index.html`.
**Create:** `mobile/tests/schedule.test.mjs` (+ `"test": "node --test tests"` in
`mobile/package.json`).

- `api.js`: a tiny client for the host — base URL + device cookie, `GET /api/waffle/schedule`,
  `POST /api/waffle/ack`, `POST /api/waffle/entries`; a timeout and a typed error.
- `notifications.js` (pure, testable in Node with injected stubs):
  - `toLocalNotifications(occurrences)` → one notification per occurrence, id = stable hash
    of `taskId + fireAt + reminderId` (32-bit positive), `schedule.at`, `allowWhileIdle: true`,
    `actionTypeId: "REMINDER"` with Complete / Snooze 10 min / Snooze 1 h / Tomorrow.
  - `diffSchedule(oldIds, newIds)` → cancel removed, schedule added, never duplicate.
  - `handleAction(action)` → ack payload.
- On app start and on `App.addListener("appStateChange", …)` active: fetch the schedule
  (next 30 days), `diffSchedule`, persist the ids in `Preferences`.
- Actions call `/api/waffle/ack`; when offline, queue in the same outbox shape as the web
  client (a small `mobile/www/app/outbox.js` is allowed) and drain on resume.
- Notification tap opens the host URL (task anchor optional).

### 18.3 — exact-alarm permission flow and boot

**Modify:** `Alarms.java`, `MainActivity.java`; **create**
`mobile/www/app/permissions.js`; `mobile/tests/permissions.test.mjs`.

- State machine: `unknown → granted → exact` / `denied` / `inexact`.
  `canScheduleExactAlarms()` (API 31+) → if false, show the settings intent
  (`ACTION_REQUEST_SCHEDULE_EXACT_ALARM`) with a one-line explanation; if the owner declines,
  fall back to inexact alarms and **say so** in the app (a quiet banner), never silently.
- `POST_NOTIFICATIONS` runtime request on first schedule (API 33+).
- Boot: re-arm from `Preferences` without a network call (the schedule is cached).
- OriginOS note: a "battery optimisation" row in the app that opens the system settings
  screen; do not claim it works.

## Pitfalls

- Notification ids must be positive 32-bit ints; hash collisions are possible — check and
  bump.
- Do not schedule more than ~200 alarms; 30 days of a few tasks is plenty. Cap and log.
- `LocalNotifications` on Android uses AlarmManager; `allowWhileIdle` matters.
- The host URL is `http://` on the tailnet in the current setup; keep
  `usesCleartextTraffic="true"`.
- `npx cap sync android` after every `www/` change, or the APK ships stale assets.
- Gradle heap is already tuned; do not raise it without recording why.
- Do not request background location here (segment 20).

## Acceptance

- The pure JS tests pass.
- The APK builds; the owner installs it; a reminder fires with the host powered off; the
  result (worked / blocked by OriginOS) is recorded in the progress report §10.
- Gates in `app/` are untouched and green.
