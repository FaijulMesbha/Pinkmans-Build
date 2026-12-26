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
# SEGMENT 03 — Parser: natural-language capture

**Your worktree:** `/home/waffle/learnharness-rebuild/wt/03` — `cd` there before anything, and keep every edit under it.

**Prompt id:** `03-parser` · **Depends on:** 02 · **Unblocks:** 05, 06, 09, 10
**Estimated work:** ~110k tokens · **Plan:** "Segment 03"

## Why

One parser feeds the capture box, Quick Add, and the API. It is pure, clock-injected,
timezone-injected, and table-tested. If it guesses, everything downstream guesses.

## Your tasks

### 03.1 — types, ids, order keys

**Create:** `src/core/waffle/types.ts`, `src/core/waffle/ids.ts`, `tests/waffle-ids.test.ts`.

Types mirror design §7.2 in camelCase: `Entry`, `EntryMedia`, `Task`, `Reminder`, `Project`,
`Section`, `Label`, `SavedView`, `Term`, `Course`, `ClassBlock`, `Assessment`, `Reading`,
`Lecture`, `NotificationRow`, `SearchHit`. Add `EntryKind` and
`OwnerType = "entry" | "task" | "course" | "assessment" | "reading" | "lecture"`.

`newId(now: number, rand?: () => number): string` — time-ordered base32 (10 chars time +
10 chars random is fine), lexicographically sortable by creation time.
`orderKey(a: string | null, b: string | null): string` — fractional index; random mid-key
for `(null, null)`, midpoint between `a` and `b` otherwise.

Test: 200 random insertions keep the list sorted; `newId` sorts by time.

### 03.2 — date parsing

**Create:** `src/core/waffle/nlp.ts`, `tests/waffle-nlp-dates.test.ts`.

Export exactly:

```ts
export interface ParseContext { now: Date; timeZone: string; projects: {id:string;name:string}[]; labels: {id:string;name:string}[]; smartDates: boolean }
export interface ParsedToken { kind: "date"|"time"|"recurrence"|"priority"|"project"|"label"; start: number; end: number; value: string }
export interface ParsedCapture { title: string; kind: EntryKind; dueAt: string | null; dueHasTime: boolean; recurrenceRule: string | null; recurrenceMode: "fixed"|"completion"|null; priority: 1|2|3|4; projectId: string | null; labelIds: string[]; reminderOffsetMin: number | null; tokens: ParsedToken[] }
export function parseCapture(text: string, ctx: ParseContext): ParsedCapture;
```

Date vocabulary: `today`, `tonight`, `tomorrow`, `tmrw`, weekday names and 3-letter
abbreviations (mon…sun), `next <weekday>`, `this <weekday>`, `<month> <day>`, `<day> <month>`,
`YYYY-MM-DD`, `D/M`, `D/M/YYYY`, `in N days|weeks|months`, `end of month`, `the Nth`.

Design decisions to encode (and test):
- `next friday` on a Friday means **+7 days**, not today. `this friday` means the coming
  Friday (today if it is Friday).
- `12/11` is **12 November** (day-first, the owner's locale).
- A date phrase with no time is an **all-day** due (`dueHasTime: false`, `dueAt` at local
  00:00 converted to UTC).
- `smartDates: false` disables date, time and recurrence recognition; priority/project/
  label tokens keep working.
- Never parse a date phrase inside a word: require Unicode-aware boundaries
  (`(?<![\p{L}\p{N}])…(?![\p{L}\p{N}])` with the `u` flag).

### 03.3 — time, priority, project, label, title rebuild

Extend the same module; `tests/waffle-nlp-tokens.test.ts`.

- Times: `at 5pm`, `5:30pm`, `17:30`, `noon`, `midnight`, `morning` 09:00, `afternoon`
  14:00, `evening` 19:00, `night` 21:00, `12am`/`12pm` correct.
- Priority: `!1`–`!4`, `p1`–`p4` → 1..4 (default 4). A bare `!` or `!5` is not a priority.
- Project: `#name`, matched case-insensitively against `ctx.projects` by exact name, then
  unique prefix. Unknown `#name` stays in the title (no project is invented).
- Label: `@name`, same matching rule against `ctx.labels`.
- Title: remove every matched token span from the original string, collapse runs of
  whitespace, trim. Token `start`/`end` index the **original** string.
- Must leave intact: `C#`, `user@host`, `wow!`, `#1 priority`, Bangla text, emoji.

### 03.4 — recurrence detection

Extend; `tests/waffle-nlp-recurrence.test.ts`. Emit an RRULE string for segment 04:

| phrase | rule |
|---|---|
| every day / daily | `FREQ=DAILY` |
| every weekday / every workday | `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR` |
| every mon,wed | `FREQ=WEEKLY;BYDAY=MO,WE` |
| every 2nd tue | `FREQ=MONTHLY;BYDAY=2TU` |
| every 3 weeks | `FREQ=WEEKLY;INTERVAL=3` |
| every 12 hours | `FREQ=HOURLY;INTERVAL=12` |
| every last day of month | `FREQ=MONTHLY;BYMONTHDAY=-1` |
| every! 2 days | same rule, `recurrenceMode: "completion"` |
| starting <date> | `recurrenceDtstart` (return it through `ParsedCapture.dueAt` as the first occurrence) |
| until <date> | append `UNTIL=YYYYMMDD` |
| for 3 weeks | append `COUNT=3` (for daily) / compute per frequency |

`every!` sets completion mode; everything else is fixed. The parser does not expand dates;
segment 04 does that.

### 03.5 — classification and `buildCapture`

**Create:** `src/core/waffle/capture.ts`, `tests/waffle-capture.test.ts`.

```ts
export function classify(text: string, chip: EntryKind | null, parsed: ParsedCapture): { kind: EntryKind; actionable: boolean };
export function buildCapture(input: { text: string; chip?: EntryKind | null; ctx: ParseContext }): { parsed: ParsedCapture; kind: EntryKind; actionable: boolean };
```

- An explicit chip wins.
- Otherwise: preference words ("i like", "i love", "liked", "favourite", "favorite") →
  `preference`; solution words ("solved", "fixed", "works now", "the fix was") → `solution`;
  a date/time/recurrence/priority → `capture` **and** `actionable: true`; else `capture`.
- `actionable` is what creates a task in segment 05.

## Pitfalls

- Do not build one giant regex. Scan left to right, match the longest phrase at each
  position, advance. This is what keeps `#1` and `C#` safe.
- Timezone: compute the local date from `ctx.now` with `Intl.DateTimeFormat(..., { timeZone }).formatToParts`,
  then build the UTC instant from those parts. Never rely on the host's local zone.
- Keep `parseCapture` deterministic: same text + same context → identical output, including
  token order.
- The title must never be empty after stripping: if it would be, keep the original text and
  leave the tokens' dates parsed (the user typed only a date; the title becomes the date
  phrase).

## Acceptance

- ~60 table rows pass across the three test files.
- A Bangla sentence with an English date token parses the date and leaves the Bangla text
  byte-identical.
- Full gates green.
