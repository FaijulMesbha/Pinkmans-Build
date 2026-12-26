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
# SEGMENT 22 — Multilingual text core (Arabic, Bahasa Melayu)

**Your worktree:** `/home/waffle/learnharness-rebuild/wt/22` — `cd` there before anything, and keep every edit under it.

**Prompt id:** `22-multilingual` · **Depends on:** 05, 07, 08, 15 · **Unblocks:** 23
**Estimated work:** ~90k tokens · **Plan:** the language addendum §L1–L4

## Why — measured, not assumed

On the current build I ran the real tokenizer:

```
stored "كِتَابٌ"   query "كتاب"   -> 0 rows
stored "الْقُرْآن" query "القرآن" -> 0 rows
stored "ﺍﻟﻜﺘﺎﺏ"  query "الكتاب" -> 0 rows   (presentation forms, what PDFs emit)
stored "rumah-rumah" query "rumah" -> 1 row
```

Arabic search is broken for exactly the two things an Arabic textbook does: harakat and
PDF presentation forms. Malay keyword search works for exact words; affixed forms need the
semantic path. This segment fixes the text core; segment 23 uses it for course material.

## Your tasks

### 22.1 — the search form (pure core)

**Create:** `src/core/waffle/normalize.ts`, `tests/waffle-normalize.test.ts`.

```ts
export function normalizeForSearch(text: string): string;
export function detectScript(text: string): "ar" | "ms" | "en" | "mixed";
```

`normalizeForSearch` is **search-only** — it never touches stored or displayed text:
1. `NFKC` (folds Arabic presentation forms to base letters).
2. Strip Arabic harakat/tanween/shadda/sukun (`\u064B-\u065F`), superscript alef
   (`\u0670`), tatweel (`\u0640`), and zero-width marks (`\u200B-\u200F`, `\u2060`).
3. Unify `[أإآٱ] → ا`, `ى → ي`, `ة → ه` (search only — it makes `مدرسه` find `مدرسة`).
4. Arabic-Indic digits `٠-٩` and Persian `۰-۹` → ASCII.
5. **Do not** strip Bangla combining marks, Latin accents, or Malay letters. Bangla
   search must behave exactly as before.

`detectScript` is a rough heuristic for defaults (counts Arabic-block vs Latin letters);
it never decides alone — the material/attachment language wins.

Tests: a table of at least 20 rows (vocalised vs bare, presentation forms, alef variants,
taa marbuta, tatweel, Arabic-Indic digits, Bangla untouched, Malay untouched, empty,
mixed). Idempotence: normalizing twice equals normalizing once.

### 22.2 — wire it into search

**Modify:** `src/server/waffle/search-index.ts`, `src/server/waffle/search.ts`,
`src/core/waffle/query.ts`.

- Every `search_index` write stores `normalizeForSearch(...)` of title/body/extra. Keep
  the display text in the source tables (snippets come from there).
- Every MATCH query normalizes the user's text the same way, before escaping.
- `rebuildSearchIndex()` re-projects every row through the normalizer; call it once from a
  small migration step or a one-shot route, so existing rows are fixed (the local DB is
  new, but the host's is not).
- Keep bm25 weights and the LIKE fallback unchanged.

Tests (`tests/waffle-arabic-search.test.ts`): insert an entry with `كِتَابٌ` and one with
`الْقُرْآن` and one with `ﺍﻟﻜﺘﺎﺏ`; `searchKeyword("كتاب")`, `searchKeyword("القرآن")`,
`searchKeyword("الكتاب")` each find theirs; Malay `rumah` finds `rumah-rumah`; a Bangla
entry still matches exactly as before; a query with harakat finds a bare stored word (the
symmetry both ways).

### 22.3 — OCR languages

**Modify:** `src/server/waffle/ml/ocr-worker.ts`, `src/server/waffle/ml/provision.ts`,
`src/core/settings.ts` (append `waffle.ocrLanguages`, default `["eng"]`; allowed `eng`,
`ara`, `msa`).

- The OCR payload carries `lang`; the worker accepts `eng`, `ara`, `msa`, and `+`
  combinations (`eng+ara`) — tesseract.js takes them.
- Provision downloads `eng`, `ara`, `msa` traineddata into `data/models/tessdata` when the
  owner presses the button; each is independent (one missing language degrades only that
  language).
- No network at OCR time, ever.

Tests: language selection from the payload; a missing traineddata returns the existing
"unavailable" shape; `provision` lists all three.

### 22.4 — RTL presentation

**Modify:** `app/globals.css`; `components/waffle/{entry-drawer,inbox-list,capture-dialog,task-row,task-drawer,search-results,media-strip}.tsx`;
`components/chat.tsx`; `components/md-blocks.tsx`.

- Add an Arabic-capable fallback to the prose and UI font stacks:
  `"Noto Naskh Arabic", "Noto Sans Arabic", "Amiri"` before the generic fallback. Do not
  bundle a font (system fallback only) and do not change the Latin fonts.
- `dir="auto"` on: prose containers, the capture textarea, entry/body/title text,
  search snippets, task titles, chat message prose, and OCR transcript folds.
- Wrap inline mixed tokens (project codes, ids, times) in `<bdi>` where they sit inside an
  RTL line.
- Do **not** set `dir="rtl"` on the app, the sidebar, or any chrome: the interface stays
  English/LTR.

Tests (`tests/waffle-rtl.test.tsx`): render pins for an Arabic entry (the prose element
carries `dir="auto"`), a mixed title (the Latin token is inside `bdi`), and the CSS contains
the Arabic fallback. No snapshot of glyphs.

### 22.5 — embedding sanity

**Create:** `tests/waffle-multilingual-embeddings.test.ts`.

With the fake embedder, prove an Arabic entry and an Arabic query are embedded and ranked
(the code path is language-agnostic); with the real model, only a manual acceptance note
(the owner downloads models). Do not download a model in tests.

## Pitfalls

- Never normalize the stored text. If a test asserts the stored body changed, the test is
  wrong.
- `remove_diacritics 0` stays. Changing it would strip Bangla vowel signs.
- The taa-marbuta fold is search-only and can create false positives (a real word spelled
  with ه). Accept it; do not apply it to display.
- `NFKC` also folds Latin ligatures; that is fine for search.
- `dir="auto"` on a container whose first strong character is Latin will still render LTR —
  that is correct. Do not force RTL per element.
- Do not add a font file to the repo; the AppImage should not grow for this.

## Acceptance

- The three failing queries above now return their rows; Bangla and Malay behaviour is
  unchanged.
- An Arabic entry renders right-aligned in the drawer/inbox and a mixed title does not
  reorder its Latin token.
- OCR can be provisioned for `ara` and `msa`.
- tsc, eslint, and your test files green.
