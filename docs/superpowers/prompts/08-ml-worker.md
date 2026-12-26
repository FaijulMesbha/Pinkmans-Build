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
# SEGMENT 08 — ML worker: embeddings, OCR, speech

**Your worktree:** `/home/waffle/learnharness-rebuild/wt/08` — `cd` there before anything, and keep every edit under it.

**Prompt id:** `08-ml-worker` · **Depends on:** 02, 07 · **Unblocks:** 15, 19
**Estimated work:** ~140k tokens · **Plan:** "Segment 08"

## Why

The memory bank's "find it by describing it" and the voice/photo inputs are local models.
They run in a **stateless worker** so they can be capped, idle-unloaded, and kept off the
ERP's cores. The host stays the only database writer.

## Proven already (do not re-litigate)

On 2026-11-01 I installed `@huggingface/transformers@4.3.2` in a scratch dir and ran
`Xenova/all-MiniLM-L6-v2` under **Electron 44.9.3 / Node 24.22**: 384-d embedding in
**4.7 ms**, 50-item batch at **1.9 ms/item**, RSS ≈200 MB. The N-API binaries load inside
Electron. Build on that; do not add a Python stack or a native rebuild.

## Your tasks

### 08.1 — the worker process and its client

**Create:** `src/server/waffle/ml/worker.ts` (the child process entry),
`src/server/waffle/ml/worker-client.ts`, `src/server/waffle/ml/jobs.ts`;
`tests/waffle-ml-client.test.ts`.

Protocol: newline-delimited JSON over a **unix socket** at `data/ml.sock`. Request
`{ id, op, payload }`, response `{ id, ok, result?, error? }`. Ops: `ping`, `embed`,
`ocr`, `transcribe`.

```ts
export type MlOp = "ping" | "embed" | "ocr" | "transcribe";
export function mlCall<T>(op: MlOp, payload: unknown, timeoutMs?: number): Promise<T>;
export function mlStatus(): Promise<{ running: boolean; models: string[]; rssMb: number }>;
export function stopMlWorkerForTest(): void;
export function enqueueMlJob(job: { kind: MlOp; ownerType: OwnerType; ownerId: string; payload?: unknown }): string;
export function runMlQueueOnce(now: Date): Promise<number>;
```

- Spawn with `spawn(process.execPath, [workerPath], { env, stdio })`; the same Node runtime
  as the server (Electron's Node in the AppImage, Node 26 on the host). Pass
  `WAFFLE_MODELS_DIR`, `WAFFLE_ML_DEVICE=cpu`, `TRANSFORMERS_OFFLINE=1` after provisioning.
- Unlink a stale socket on start; wait for `ping` before declaring ready; kill after 10
  minutes idle; respawn on the next call.
- `jobs.ts` owns `ml_jobs`: enqueue, claim one at a time, retry with attempts, and requeue
  an in-flight job after a restart (the row is the durable state).
- The worker **must not** import `src/server/waffle/db.ts` or anything that opens the DB.
  Lint will not catch this; check by eye.

### 08.2 — embeddings

**Create:** `src/server/waffle/embeddings.ts`, `src/server/waffle/ml/embed-worker.ts`;
`tests/waffle-embeddings.test.ts`.

```ts
export function embedOwner(ownerType: OwnerType, ownerId: string): Promise<void>;
export function searchSemantic(q: string, opts?: { types?: OwnerType[]; limit?: number }): Promise<Array<{ ownerType: OwnerType; ownerId: string; score: number }>>;
export function reindexEmbeddings(): Promise<number>;
```

- Model: `intfloat/multilingual-e5-small` (ONNX q8) via `pipeline("feature-extraction", …)`.
  Prefixes: `query: ` for searches, `passage: ` for stored text.
- Store `dim`, `vec` (Float32 BLOB), `text_hash`; skip when the hash is unchanged.
- Cosine over a preallocated `Float32Array` buffer; load vectors once per process, refresh
  on write.
- Text to embed: title + body + why (truncate to ~512 tokens); tasks use title + notes.
- A missing model (not provisioned) → `searchSemantic` returns `[]` and the status says
  `needsDownload`; never throw into a UI path.

### 08.3 — OCR and speech

**Create:** `src/server/waffle/ml/ocr-worker.ts`, `src/server/waffle/ml/asr-worker.ts`;
**modify** `src/server/waffle/media.ts`; `tests/waffle-ocr.test.ts`.

- OCR: `tesseract.js` with `langPath = data/models/tessdata` and `eng` only (the owner's
  academics are English; Bangla is speech-only). On success write `media.ocr_text` and call
  `indexRow` again for the owner. On failure set `ocr_state = "failed"` and keep the row
  usable.
- Speech: `pipeline("automatic-speech-recognition", "Xenova/whisper-base")`, multilingual
  (Bengali included). Input is a 16 kHz mono WAV path; write `media.transcript` and
  `duration_ms`, then re-index.
- A language/language-pack that is unavailable degrades to `unavailable` — never a network
  fetch at runtime.

### 08.4 — provisioning and status

**Create:** `src/server/waffle/ml/provision.ts`, `app/api/waffle/ml/status/route.ts`,
`app/api/waffle/ml/reindex/route.ts`; **replace the stub**
`components/settings/ml-section.tsx` (segment 06 created it; you own that file now — do not
edit `settings-dialog.tsx`); `tests/waffle-ml-status.test.ts`.

- `provision()` downloads the ONNX files and `eng.traineddata` into `data/models/` with a
  progress callback; it is the only code allowed to touch the network for models, and only
  when the owner presses the button.
- Status: `{ embed: "ready"|"missing", whisper: "ready"|"missing", ocr: "ready"|"missing", rssMb, model }`.
- Reindex: enqueue embeddings for every entry/task in pages; return the count.
- `ml-section.tsx`: three rows with state + a "Download models" button + the resource note
  ("runs on the E-cores, capped at 1.5 GB").

## Pitfalls

- `@huggingface/transformers` is ESM; the worker should be ESM (the repo is `"type":
  "module"`). Import it **inside** the worker, never in the Next server process.
- `env.cacheDir` must point at `data/models/hf`; `env.allowRemoteModels = false` once
  provisioned, so a query never reaches the network.
- `electron-builder.yml` needs `asarUnpack` for `node_modules/onnxruntime-node/**`,
  `node_modules/sharp/**`, `node_modules/@huggingface/tokenizers/**`. Do it in this segment.
- Do not run the model in the request path for OCR/transcribe; those are `ml_jobs`.
- Embedding at capture time may be synchronous-ish (a ~5 ms call) but must still be
  resilient: a worker failure logs and leaves the entry unembedded, never fails the save.
- Tests must fake the model. Do not download a model in CI/test. Provide a
  `WAFFLE_ML_FAKE=1` worker mode that returns deterministic vectors for a given text.

## Acceptance

- With the real models provisioned on this machine: a capture is embedded end-to-end;
  an image's OCR text is found by keyword search; a 3-second WAV transcribes.
- `ml/status` reports three ready states; `ml/reindex` counts.
- Full gates green.
