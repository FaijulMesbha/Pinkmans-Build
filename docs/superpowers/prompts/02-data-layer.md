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
# SEGMENT 02 — Data layer: config, database, migrations, backup, settings

**Your worktree:** `/home/waffle/learnharness-rebuild/wt/02` — `cd` there before anything, and keep every edit under it.

**Prompt id:** `02-data-layer` · **Depends on:** 01 · **Unblocks:** 03–16
**Estimated work:** ~90k tokens · **Plan:** "Segment 02"

## Why

Every later segment writes to one SQLite database. This segment creates the only place that
knows how to open it, migrate it, back it up, and read its settings. Get the shape right and
the rest of the project is mechanical.

## Your tasks

### 02.1 — paths, `db.ts`, migration runner

**Create:** `src/server/waffle/db.ts`, `src/server/waffle/migrations.ts`,
`tests/waffle-db.test.ts`.
**Modify:** `config.ts`.

Add to `config.ts` (inside `PATHS.data`): `waffleDb`, `waffleMedia`, `waffleBackups`,
`waffleModels`. Export them through `PATHS` exactly like the existing paths.

`db.ts` exports:

```ts
export function waffleDb(): DatabaseSync;
export function migrate(db: DatabaseSync): void;
export function withTx<T>(db: DatabaseSync, fn: () => T): T;
export function resetWaffleDbForTest(): void;
```

Behaviour:
- singleton on `globalThis` (Next compiles routes as separate module entries — module-level
  state forks; this is the same law as `src/core/events.ts` and `src/server/turn-liveness.ts`).
- open with `new DatabaseSync(WAFFLE_DB_FILE)` — **no** `allowExtension`, we do not load
  any native extension.
- pragmas on open: `journal_mode=WAL`, `synchronous=NORMAL`, `busy_timeout=5000`,
  `foreign_keys=ON`, `mmap_size=67108864`.
- create `data/media/`, `data/backups/`, `data/models/` if missing.
- `migrate` is forward-only and transactional: read `PRAGMA user_version` (or a
  `schema_migrations` table — pick one and document it), apply each entry in
  `MIGRATIONS` whose version is greater, record it, set the new version, commit. If the
  stored version is **greater** than `SCHEMA_VERSION`, throw
  `new Error("waffle schema is newer than this build")` and leave the file untouched.
- `resetWaffleDbForTest()` closes and clears the singleton (tests need a fresh file per
  test file; `LH_DATA_DIR` is set before the first import, so the path is fixed per
  process).

`migrations.ts`: `SCHEMA_VERSION`, and `MIGRATIONS: readonly { version: number; sql: string }[]`.
**SQL lives in TypeScript template strings, not `.sql` files** — the Next standalone build
would not carry loose files reliably, and the repo's runtime is bundled.

### 02.2 — schema v1

Implement design §7.2 **verbatim**: `entries`, `collections`, `media`, `entry_links`, `tags`,
`entry_tags`, `search_index`, `search_fts`, `projects`, `sections`, `tasks`, `reminders`,
`task_completions`, `task_tags`, `activity`, `saved_views`, `terms`, `courses`,
`class_blocks`, `assessments`, `readings`, `lectures`, `embeddings`, `ml_jobs`,
`model_state`, `gcal_state`, `gcal_events`, `notifications`, `client_ops`, `sync_state`.

Also the indexes listed right after the schema, including the partial
`CREATE INDEX ... ON reminders(next_fire_at) WHERE enabled = 1`.

`search_fts` is external-content over `search_index`:
`content='search_index', content_rowid='rowid', tokenize="unicode61 remove_diacritics 0", prefix='2 3'`.

### 02.3 — backup and prune

**Create:** `src/server/waffle/backup.ts`, `tests/waffle-backup.test.ts`.

```ts
export interface BackupResult { dir: string; dbBytes: number; files: string[] }
export function runBackup(opts: { now: Date; dataDir: string; backupDir?: string }): BackupResult;
export function pruneBackups(backupDir: string, now: Date, daily?: number, monthly?: number): string[];
```

- DB: `VACUUM INTO '<path>'`. `VACUUM INTO` does not take a bound parameter reliably —
  build the statement with a single-quote-escaped absolute path, and delete an existing
  target first (VACUUM INTO refuses to overwrite).
- JSON stores: `graph/`, `chats/`, `settings.json`, `remote-access.json` — copy text files
  line-validated: split on `\n`, keep only lines that `JSON.parse` cleanly when the file is
  `.jsonl`, and drop/report a trailing partial line. Never "repair" a line silently.
- Media: hardlink mirror (`fs.linkSync`) under `media/`, falling back to copy across
  devices (EXDEV).
- **Exclude** `auth.json` and `models/` explicitly, and assert their absence in the test.
- Retention: 14 daily + 6 monthly, deterministic given `now`.

### 02.4 — the `waffle` settings block

Implement design §7.5 in `src/core/settings.ts`, following the file's existing pattern (a
`WaffleSettings` interface, a factory entry in `FACTORY_SETTINGS`, a `sanitizeWaffle()`
called from the resolver). Clamp as the design says. Preserve unknown keys. An old record
without `waffle` must resolve to the factory.

**Create every key now, including the ones later segments use** — this file is owned by this
segment only, so nobody else may edit it: `smartDates`, `defaultCaptureKind`,
`defaultReminderOffsetMin`, `snoozeDefaultMin`, `quietHours`, `mirrorRemindersToGcal`,
`calendarId`, `gcalOwnerEmail`, `ml` (`embedModel`, `whisperModel`, `budget`), `cloudAssist`
(`enabled`, `dailyTokenBudget`), `resurfaceCard`. Clamp/validate each; unknown keys survive.
Later segments read these keys; if one is missing they must not add it — they report it.

## Pitfalls

- Tests that import `config.ts` bind `PATHS` at import time. Set `LH_DATA_DIR` **first**.
- `DatabaseSync` is synchronous; do not wrap it in promises.
- `withTx` must roll back on throw and rethrow; do not swallow errors.
- Do not put SQL in routes or components. This segment owns all of it so far.
- Node 26 prints an experimental warning for `node:sqlite` on some versions; it is harmless
  — do not suppress stderr in tests.
- The migration must be runnable twice in a row (idempotent) and must not lose data.

## Acceptance

- `tests/waffle-db.test.ts`, `tests/waffle-schema.test.ts`, `tests/waffle-backup.test.ts`,
  `tests/settings-waffle.test.ts` pass.
- A backup taken from a seeded temp dir opens with `PRAGMA integrity_check` = `ok`, and the
  truncated JSONL line is absent.
- Full gates green.

Record the new file map rows in the progress report §9.
