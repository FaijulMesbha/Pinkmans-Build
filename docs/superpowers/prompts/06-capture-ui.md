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
# SEGMENT 06 — UI foundation, capture dialog, inbox, outbox

**Your worktree:** `/home/waffle/learnharness-rebuild/wt/06` — `cd` there before anything, and keep every edit under it.

**Prompt id:** `06-capture-ui` · **Depends on:** 05 · **Unblocks:** 07, 10, 14, 16
**Estimated work:** ~130k tokens · **Plan:** "Segment 06"

## Why

This is the habit surface: capture in under ten seconds, see everything in one log, never
lose a thought when the host is away. The design's whole point stands or falls here.

## Read before you code

- `app/AGENTS.md` requires you to read the bundled Next.js 16 docs before writing framework
  code: `app/node_modules/next/dist/docs/`. This version has breaking changes; do not write
  from memory.
- Study two existing surfaces first: `components/settings/settings-dialog.tsx` (a centered
  portal dialog with a left nav) and `components/extraction-log-panel.tsx` (a right drawer
  that only fetches while open). Match their idioms.

## Your tasks

### 06.1 — gold tokens, nav block, `/` → Today, `/graph`

**Modify:** `app/globals.css` (add `--lh-gold: #f5b841`, `--lh-gold-soft: #f5b8411f`,
`--lh-gold-line: #f5b84166`, and `--lh-p1: #e5484d`, `--lh-p2: #f76b15`,
`--lh-p3: #3e63dd`, `--lh-p4: #6e6e6e`; expose the ones that need utilities through
`@theme inline` exactly like the existing tokens).
**Create:** `components/waffle/nav.tsx`, `components/waffle/empty-surface.tsx`,
`app/graph/page.tsx` (move the current `app/page.tsx` content there).
**Modify:** `app/page.tsx` (becomes the Today surface — for now the placeholder from
`empty-surface.tsx` with the real view landing in segment 10), `components/sidebar.tsx`
(the new block above the sessions list).

Nav rows, in order: `Today` `/`, `Inbox` `/inbox`, `Tasks` `/tasks`, `Memory` `/memory`,
`Academic` `/academic`, then a collapsible `Projects` list (empty until segment 09), then
pinned saved views (empty for now). A hairline separates them from the existing
Teaching/Practice filter and sessions. Use the sidebar's existing row language (mono, 11px
uppercase headers, active = `bg-accent`); the active indicator gets a 2px gold left rule,
nowhere else.

**Settings sections (you own `settings-dialog.tsx` for the whole project):** add the four
section entries `Waffle`, `Study`, `Calendar`, `ML` to its nav, importing
`components/settings/{waffle,calendar,ml,study}-section.tsx`. Create those four files as
**stubs** this segment — each exports a component rendering one quiet line ("Not configured
yet."). Segments 08 (ml), 12 (calendar), 14 (study) and 16 (waffle) replace exactly one stub
each; nobody else edits `settings-dialog.tsx`. Keep the section order: Providers, Agent,
Appearance, Graph, Waffle, Study, Calendar, ML, Remote devices, Keyboard, General.

`/graph` must render exactly what `/` renders today (same `Home` component, same
`dynamic = "force-dynamic"` and settings reads). Do not change `Home`.

### 06.2 — the capture dialog

**Create:** `components/waffle/capture-dialog.tsx`, `components/waffle/type-chips.tsx`,
`lib/outbox.ts`; **create** `tests/capture-dialog.test.tsx`, `tests/outbox.test.ts`.

Behaviour:
- Opens from `⌘⇧Space`, from `Q` (task chip preselected), from the gold `+` button, and from
  a nav "Capture" row.
- One prose textarea (the `lh-input` class), type chips `Task · Solution · Preference ·
  Note · Win`, a mono preview line built from the pure parser (`Sat 8 Nov, 17:00 · #math201
  · P2`), photo and mic buttons (disabled with a "coming in segment 07/08" title until
  then), Enter saves, Escape closes, a 10-second `Saved · Undo` toast.
- After a preference save only: an inline optional "What did you like about it?" input that
  PATCHes the entry. It never blocks.
- "Seen before" strip after save: call the search API for the new entry's text and render up
  to 3 results. It is absent until segment 15 ships embeddings; guard with a feature check,
  do not build search here.
- The dialog is a client component in a portal, centered, same widths as the settings
  dialog, and must not steal focus from the textarea on re-render.

`lib/outbox.ts` is the client queue. Keep it pure and injectable:

```ts
export interface OutboxStorage { get(key: string): Promise<string | null>; set(key: string, v: string): Promise<void> }
export function enqueue(op: OutboxOp): Promise<void>;
export function drain(send: (op: OutboxOp) => Promise<{ ok: boolean; retry: boolean; message?: string }>): Promise<DrainResult>;
export function pendingCount(): Promise<number>;
```

Storage: IndexedDB in the browser, in-memory in tests. The op carries an `idempotencyKey`
generated once at enqueue time.

### 06.3 — inbox and entry drawer

**Create:** `components/waffle/inbox-list.tsx`, `components/waffle/entry-drawer.tsx`,
`app/inbox/page.tsx`, `app/memory/page.tsx`; `tests/inbox-list.test.tsx`.

- Rows: date (mono, 11px), title (prose, 14px), kind dot, one italic muted `why` line,
  a small task badge + inline checkbox when the entry has a linked task.
- Group by day; the list is chronological; the pinned star uses gold.
- Drawer from the right (same shape as the extraction log panel): body prose, why, tags,
  collection, linked task, activity (read-only), and a "copy text" action.
- Empty state: one quiet line and the capture hint. No illustrations.

### 06.4 — outbox drain and the offline badge

**Create:** `components/waffle/offline-badge.tsx`, `tests/outbox-drain.test.ts`.

- Drain on mount, on `online`, and every 30s while pending > 0.
- Retry with exponential backoff (1s, 2s, 4s, capped 30s); a 4xx validation error parks the
  op with a readable message instead of retrying forever.
- Preserve order; never drop an op on a transient failure.
- The badge sits next to the nav Capture row: `n queued` in gold, hidden at zero.
- A drained capture must appear in the Inbox exactly once (the key does the work).

## Pitfalls

- Server components cannot use hooks or IndexedDB. Mark the interactive files `"use client"`.
- `renderToStaticMarkup` tests need `(globalThis as Record<string, unknown>).React = React;`
  before importing a component — copy the pattern from `tests/extraction-log-panel.test.tsx`.
- The dialog is rendered inside `AppShell`; the existing sidebar already owns the portal
  provider pattern — do not create a second one.
- Do not add a global keydown listener per component; use the existing keyboard registry
  (`components/keyboard-shortcuts.tsx`) and let segment 10 extend it.
- Never use `window`/`document` at module scope (SSR).
- No focus rings: the no-ring law is global; the textarea's affordance is a 1px gold border
  on `:focus-within`, not an outline.
- The gold accent appears **only** on the five surfaces in design §12.2.

## Acceptance

- With the server stopped, a capture stays queued and the badge shows it; with the server
  back, it appears once in the Inbox.
- The nav shows the new rows; `/` is Today; `/graph` is the old home.
- Render pins pass; full gates green.
