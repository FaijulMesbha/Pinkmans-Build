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
# SEGMENT 23 — Course material: book/slides upload, link, search, teach

**Your worktree:** `/home/waffle/learnharness-rebuild/wt/23` — `cd` there before anything, and keep every edit under it.

**Prompt id:** `23-materials` · **Depends on:** 13, 22 · **Unblocks:** 24, 25
**Estimated work:** ~140k tokens · **Plan:** the language addendum §L5–L6

## Why

The owner has a 300-page Arabic textbook and Malay slide decks. He needs to upload them
per course, have them searchable, and have the teacher able to read them. The existing
notes import runs full LLM extraction, which is the wrong tool for a whole book: slow,
costly, and it does not index the text.

**Decision (addendum L5):** a material is a file plus deterministically parsed segments.
Upload → parse → store → index → link to a course. Teaching reads the stored text. Graph
extraction stays an explicit per-chapter action, out of scope here.

## Your tasks

### 23.1 — migration 2

**Modify:** `src/server/waffle/migrations.ts` (append; never edit migration 1).

```sql
ALTER TABLE courses ADD COLUMN language TEXT;            -- 'ar' | 'ms' | 'en' | NULL
CREATE TABLE materials (
  id TEXT PRIMARY KEY, course_id TEXT, kind TEXT NOT NULL,   -- book|slides|notes|study_plan
  title TEXT NOT NULL, language TEXT, original_name TEXT, file_path TEXT NOT NULL,
  text_path TEXT, bytes INTEGER, pages INTEGER,
  status TEXT NOT NULL DEFAULT 'uploaded',                   -- uploaded|parsed|failed
  parse_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE material_segments (
  id TEXT PRIMARY KEY, material_id TEXT NOT NULL, ord INTEGER NOT NULL,
  anchor TEXT NOT NULL, label TEXT NOT NULL, page INTEGER, text TEXT NOT NULL
);
CREATE INDEX materials_course ON materials(course_id, created_at);
CREATE INDEX material_segments_material ON material_segments(material_id, ord);
```

Bump `SCHEMA_VERSION` to 2. A test opens a v1 DB and migrates it without data loss.

### 23.2 — the material store

**Create:** `src/server/waffle/materials.ts`, `tests/waffle-materials.test.ts`.

- `createMaterial({ courseId, kind, title, language, filename, bytes })` writes
  `data/materials/<id>/original.<ext>` (streamed or buffered with a 100 MB cap), then
  `status: uploaded`.
- `parseMaterial(id)` calls the existing `parseSource(filePath, bytes)` (do not duplicate
  the parser), writes `segments.json` + `text.md` under the material dir, inserts
  `material_segments`, sets `pages`, `text_path`, `status: parsed`, and re-indexes.
- `deleteMaterial(id)` removes rows, segments, index rows and the directory.
- `listMaterials(courseId)`, `getMaterial(id)`.

Tests: create with a tiny PDF and a tiny PPTX fixture → segments stored, `text.md`
written, `status: parsed`; deleting removes the dir and the index rows; a parse failure
records `failed` + the message and leaves the upload usable.

### 23.3 — Arabic-safe PDF parsing

**Modify:** `src/agent/subagents/source-parse.ts`.

- `pdfLines` currently sorts runs left→right. Detect RTL per line (majority Arabic-block
  characters) and order runs right→left on those lines; keep LTR lines exactly as they are.
- Apply `NFKC` to extracted text so presentation forms become base letters (display too —
  a PDF's presentation forms are not meaningful to keep).
- Flag a page whose text layer looks broken (very few letters, mostly symbols, or a
  reversed-run heuristic) in `scannedPages` (the existing field) so the UI can offer OCR
  with `ara` instead of silently producing nonsense.
- Unit-test the line helper with crafted `PdfTextItem[]` (pure, no PDF file): an LTR line,
  an RTL line, a mixed line.

Do not change the LTR path's behaviour: existing M1 tests must stay green.

### 23.4 — routes and index

**Create:** `app/api/waffle/materials/route.ts` (POST multipart, GET list),
`app/api/waffle/materials/[id]/route.ts` (GET detail, DELETE),
`app/api/waffle/materials/[id]/parse/route.ts` (POST re-parse).
**Modify:** `src/core/waffle/types.ts` (`OwnerType` += `material_segment`),
`src/server/waffle/search-index.ts` (index a segment: title = material title, body =
segment text, extra = `anchor` + `label` + language), `src/server/waffle/search.ts`
(group material hits by material, keep the anchor).

- POST: `courseId`, `kind`, `title`, `language`, `file`; cap 100 MB; 415 on unsupported
  mime (`application/pdf`, PPTX, DOCX, text/markdown, plain text).
- Parse automatically after upload unless `?parse=0`.
- Search results include `materialId`, `materialTitle`, `anchor`, `label` so the UI can
  show "LQAD 2002 · page 42".

Tests: upload a small PDF, parse, `searchKeyword` finds a word from it, delete removes the
hit; a 101 MB upload is rejected; an unsupported mime is 415.

### 23.5 — the course Materials tab

**Create:** `components/waffle/academic/materials-tab.tsx`.
**Modify:** `components/waffle/academic/course-page.tsx` (add the tab),
`components/waffle/search-results.tsx` (material group).

- The tab lists materials (kind icon, pages, language, status), an upload control (file +
  kind + language), a delete with confirm, and a re-parse action on failure.
- Each material has **Teach this** → creates a chat (existing chat API) whose first message
  is a short, fixed instruction: the material's title, course, language, absolute
  `text_path`, and "ask the learner which chapter/page to start with; read the file
  yourself." Then navigates to the chat.
- A course language selector (`ar` / `ms` / `en` / none) on the course header; it sets
  `courses.language` and is inherited by new materials.

Tests: render pins for the tab (rows, status), the upload payload builder, the Teach-this
message text, and the language selector's PATCH.

### 23.6 — grouping and snippets

Search returns at most 3 hits per material, ordered by bm25, with the anchor label; the UI
renders one row per material with "page 42 · 3 matches". Clicking opens the material
detail (a drawer or the course tab) at that anchor — a read-only viewer of the stored
segment text is enough; no PDF viewer.

## Pitfalls

- **Do not** run graph extraction on upload. That is the whole point of L5.
- Do not copy `parseSource`; call it. Keep M1's parser as the single implementation.
- Large files: cap at 100 MB, stream to disk where possible, and never load the parsed text
  into a single DB row for a 300-page book — segments are rows.
- The material dir must live under `data/materials/`, so backup and delete are predictable.
- Idempotent re-parse: delete old segments and index rows in one transaction, then insert.
- Arabic PDF pages that fail must be visible in the UI as "text layer may be broken — OCR
  this page", not silently empty.

## Acceptance

- Upload a real Malay PPTX and a real Arabic PDF; both parse; a search for a word in each
  finds the material with its anchor.
- "Teach this" opens a chat that can read the book and answer about a chapter.
- Deleting a material removes it from search and disk.
- tsc, eslint, and your test files green.
