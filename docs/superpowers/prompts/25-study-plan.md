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
# SEGMENT 25 — Study-plan import

**Your worktree:** `/home/waffle/learnharness-rebuild/wt/25` — `cd` there before anything, and keep every edit under it.

**Prompt id:** `25-study-plan` · **Depends on:** 13, 23 · **Unblocks:** —
**Estimated work:** ~90k tokens · **Plan:** the language addendum §L8

## Why

Every course usually hands out a study plan or syllabus: week-by-week topics, assessment
names, dates and weights. Typing that in is exactly the logistics the harness exists to
absorb. The owner wants to upload it per course, review what the app understood, and have
the assessments, readings and tasks appear.

**Decision:** parse the document deterministically, show an **editable preview**, and
create records only after the owner confirms. No silent writes, no AI-only extraction in
this segment.

## Your tasks

### 25.1 — pure extraction

**Create:** `src/core/waffle/study-plan.ts`, `tests/waffle-study-plan.test.ts`.

```ts
export interface PlanItem {
  kind: "assessment" | "reading" | "task";
  title: string;
  dueAt: string | null;          // ISO UTC, all-day = local 00:00
  week: number | null;
  weightPct: number | null;
  maxScore: number | null;
  assessmentKind: "assignment" | "quiz" | "exam" | "project" | "lab" | "presentation" | null;
  sourceAnchor: string;          // the segment anchor it came from
  confidence: "high" | "low";
}
export function extractPlan(segments: { anchor: string; label: string; text: string }[], opts: { now: Date; timeZone: string }): PlanItem[];
```

Rules:
- Recognise assessment words (`assignment`, `quiz`, `test`, `exam`, `midterm`, `final`,
  `project`, `presentation`, `lab`, `tutorial`) and Malay equivalents (`tugasan`, `kuiz`,
  `ujian`, `peperiksaan`, `projek`, `pembentangan`, `amali`) plus Arabic (`واجب`, `اختبار`,
  `امتحان`, `مشروع`).
- Dates: `DD/MM`, `D Month YYYY`, `Month D`, `Week N` (resolved against the course term's
  start date if available, else `now`), Arabic-Indic digits through segment 22's
  normalizer; month names in English and Malay (`Januari`…`Disember`).
- Weights: `20%`, `20 %`, `weight: 20`, `(20 marks)`.
- A line with a date but no assessment word is a `task`; a line starting with a reading
  verb (`Read`, `Baca`) or containing page ranges is a `reading`.
- Never invent a date or a weight: `null` and `confidence: "low"` instead.
- Deterministic: same segments + same clock → same items.

Tests: a table of ~20 lines across English, Malay and Arabic, including a line with two
dates, a percentage in a separate column, and a week-only line. Bangla/Chinese text that
looks like a plan must not crash.

### 25.2 — storage

**Modify:** `src/server/waffle/migrations.ts` (migration 3):

```sql
CREATE TABLE study_plan_items (
  id TEXT PRIMARY KEY, material_id TEXT NOT NULL, kind TEXT NOT NULL,
  title TEXT NOT NULL, due_at TEXT, week INTEGER, weight_pct REAL, max_score REAL,
  assessment_kind TEXT, source_anchor TEXT, confidence TEXT NOT NULL,
  created_entity_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX study_plan_items_material ON study_plan_items(material_id);
```

Bump `SCHEMA_VERSION` to 3. The uploaded plan is a `materials` row with `kind = 'study_plan'`
(segment 23's table); its segments feed the extractor.

### 25.3 — routes

**Create:** `app/api/waffle/academic/study-plan/route.ts` (POST upload + extract preview;
GET list by course), `app/api/waffle/academic/study-plan/[id]/route.ts` (GET preview as
editable items; PATCH one item; DELETE the upload),
`app/api/waffle/academic/study-plan/[id]/confirm/route.ts` (POST confirm).

- POST: multipart (`courseId`, `file`), cap 100 MB, parse via segment 23's material store,
  extract, persist the items **unconfirmed**, return them. No assessments yet.
- PATCH: edit title/date/weight/kind before confirming (the preview is the contract).
- Confirm: for each selected item, create the entity through segment 13's APIs:
  `assessment` (with `weight_pct`, `max_score`, due date), `reading`, or `task`. Write
  `created_entity_id`; a second confirm of the same item must **not** duplicate (skip if
  `created_entity_id` is set). One transaction per item, one `waffle-changed` per batch.
- Idempotency-Key on POST and confirm.

Tests: upload a fixture syllabus → items; edit one; confirm → the assessments exist and the
grades table shows them; confirm again → no duplicates; delete the upload → items and
created entities stay (the plan is a source, not an owner) or are removed with a flag —
pick one and document it.

### 25.4 — the UI

**Modify:** `components/waffle/academic/materials-tab.tsx` (a "Study plan" upload action)
and `components/waffle/academic/course-page.tsx`; **create**
`components/waffle/academic/study-plan-panel.tsx`.

- Upload → a preview table: checkbox, kind, title, date, weight, confidence, source anchor.
  Low-confidence rows are visually quiet-marked (mono `?`), not red.
- Inline edit of title/date/weight/kind; "Confirm selected" → creates; a result line says
  how many were created.
- The panel sits in the Materials tab, below the material list; no new top-level tab.
- Copy tone: "here is what I read — fix anything wrong, then confirm", not "import".

Tests: render pins for the preview rows and the confidence marker; the confirm payload
builder sends only selected ids.

## Pitfalls

- **Never create assessments on upload.** Preview first, confirm second.
- Do not call a model. If the rule-based extraction misses something, the owner edits it in
  the preview; AI structuring is a later segment.
- Dates are local; store UTC all-day at local 00:00 via `Intl` parts (the repo's law).
- Weight parsing must not treat a year (`2026`) or a page number as a percentage.
- Re-confirm is the failure mode that matters: test it explicitly.
- The plan's text may be Arabic or Malay; use segment 22's normalizer for digits, not a
  second implementation.

## Acceptance

- A real syllabus upload produces a sensible preview, the owner edits one row, confirms,
  and the assessments appear in the course with the right dates and weights.
- Confirming twice creates nothing twice.
- tsc, eslint, and your test files green.
