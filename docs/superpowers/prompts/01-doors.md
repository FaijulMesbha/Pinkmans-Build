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
# SEGMENT 01 — Doors: the listener forwards the host's secret

**Your worktree:** `/home/waffle/learnharness-rebuild/wt/01` — `cd` there before anything, and keep every edit under it.

**Prompt id:** `01-doors` · **Depends on:** nothing · **Unblocks:** every remote feature
**Estimated work:** ~20k tokens · **Plan:** "Segment 01"

## Why this is first

`proxy.ts` requires `x-learnharness-desktop` on **every** `/api/*` request. The M3 remote
listener deliberately strips that header while proxying. In a packaged build this means
every API call from a paired device returns 403 — including `POST /api/pair`, so a device
cannot even pair. I verified this against the real packaged server:

```
GET /api/graph (no header, forwarded)  -> 403 {"error":"Desktop API access requires the trusted LearnHarness window."}
GET /api/graph (with the secret)       -> 200
```

Until this is fixed, nothing else in this project can be used from the phone or tablet.
It is one behaviour change, three tests, and one deviation-doc row.

## Your tasks (from the plan)

### Task 01.1 — inject the host secret on every forwarded request

**Modify:** `src/server/remote-access.ts` (the `proxy(req, res)` function, near the header
rewrite at roughly line 551). `tests/remote-access-proxy.test.ts`.

The function currently does:

```ts
const headers = { ...req.headers };
delete headers["x-learnharness-desktop"];
```

After the delete, and **before** the `http.request(...)` call, add the host secret:

```ts
const secret = process.env.LH_DESKTOP_API_SECRET;
if (secret && secret.length >= 64) headers["x-learnharness-desktop"] = secret;
```

Rules:
- Read `process.env` **at call time**, not at module load. The test sets the env in
  `before()` after the module is imported.
- Do **not** branch on the path. `/api/pair` is forwarded too, and its route enforces the
  pairing token; every other path is authenticated by the listener before this point.
- Never let a client-supplied value through: the `delete` must happen first.

### Tests (all three in `tests/remote-access-proxy.test.ts`)

1. authenticated traffic — request `/api/graph` with the paired device cookie; the stub
   upstream saw `x-learnharness-desktop` exactly equal to the secret.
2. the pairing door — `POST /api/pair` with a valid pairing token, unauthenticated; the
   stub saw the header too.
3. a forged header — send `x-learnharness-desktop: forged` with a valid cookie; the stub
   saw the host's secret, never `forged`.

Set `process.env.LH_DESKTOP_API_SECRET = "s".repeat(64)` in `before` and delete it in
`after`, so the rest of the file is unaffected. The suite already boots the real listener
and a stub upstream on loopback; use its `lastSeen` capture.

### Task 01.2 — record the door model

**Modify:** `docs/waffle.md` — append a row **#16** to the deviations table:

> **The remote listener forwards the host's desktop capability secret** (after device-token
> or pairing-token authentication; inbound values are always stripped). Reasoning:
> `proxy.ts` gates every `/api/*` route, and M3 stripped the header, so packaged remote
> traffic 403'd — including `/api/pair`, which made pairing impossible. A browser now
> reaches Next only through the listener; the Electron window remains the only unpaired
> door and cannot leave the host.

Match the table's existing voice (a short "Decision", a "Reasoning", a "When" cell).

## Files you may touch

- `src/server/remote-access.ts` — only the `proxy()` function.
- `tests/remote-access-proxy.test.ts`.
- `docs/waffle.md`.

Nothing else. Do not touch `proxy.ts`, `desktop-access.ts`, or the settings UI.

## Pitfalls

- **Do not** add an exemption in `proxy.ts` for `x-lh-forwarded`. That would make any local
  process able to call the API and it would break the "one door" model in the design. The
  listener is the trusted proxy; it holds the secret.
- The existing proxy test asserts the secret is **stripped** from what the upstream sees
  ("the desktop secret never crosses"). That assertion becomes wrong: update it to assert
  the host's secret replaces the forged one. Read the whole test file before editing so
  you do not contradict another case.
- Keep the header rewrite in the same order: strip, then forwarded headers, then the
  secret, then `host`.
- The listener must keep working when the env var is absent (dev/headless): no header, no
  throw.

## Acceptance

- `NODE_ENV=test node node_modules/tsx/dist/cli.mjs --test tests/remote-access-proxy.test.ts`
  passes, including the three new cases.
- tsc, eslint, and the full suite are green.
- The progress report says the listener forwards the secret and cites the test names.

Do not deploy anything, do not start the app, do not touch the host machine.
