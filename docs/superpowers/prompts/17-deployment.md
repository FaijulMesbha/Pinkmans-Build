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
# SEGMENT 17 — Host deployment and cutover

**Your worktree:** `/home/waffle/learnharness-rebuild/wt/17` — `cd` there before anything, and keep every edit under it.

**Prompt id:** `17-deployment` · **Depends on:** 11, 12 · **Unblocks:** 18–21
**Estimated work:** ~80k tokens (plus an owner-gated live step) · **Plan:** "Segment 17"

## Why

The app must run on the ASUS TUF beside an ERP server, without sudo, and survive reboots.
This segment ships the deployment and proves it does not disturb the ERP.

## Read first

Design §6 (doors, deployment, limits). Facts already verified:

- `ssh waffle@100.124.202.57` works from this machine.
- Ubuntu 26.04, Node 22.23 system-wide, **sudo needs a password** → everything user-space.
- cgroup v2 with `cpu cpuset io memory`; `systemctl --user` works; `Linger=no`.
- ERP footprint at idle: `erp-db` (postgres) ≈113 MB, uvicorn ≈273 MB, ~0% CPU, load 0.27.

## Your tasks

### 17.1 — scripts and units (no host access)

**Create:** `scripts/host/install.mjs`, `scripts/host/upgrade.mjs`, `scripts/host/backup.mjs`,
`scripts/host/waffle-host.service`, `scripts/host/waffle-ml.service`,
`scripts/host/waffle-host.env.example`; `tests/host-scripts.test.ts`.

- `install --dry-run` prints every step and writes nothing; without the flag it is
  idempotent (re-running does not duplicate anything).
- It downloads a Node 26 tarball into `~/.local/share/waffle/runtime`, verifies the
  checksum, extracts, and records the version.
- `upgrade` builds here (`next build` + `scripts/build-server.mjs`), rsyncs `server/` + the
  client build to the host, runs migrations on start, restarts the unit, and prints the
  health URL.
- `backup` calls `runBackup` with `WAFFLE_BACKUP_DIR` (default `data/backups`).
- Units: `waffle-host.service` with `CPUQuota=250%`, `MemoryMax=3G`, `Nice=5`, `IOWeight=50`,
  `Restart=always`, `EnvironmentFile=%h/.config/waffle/waffle-host.env`;
  `waffle-ml.service` with `AllowedCPUs=12-19`, `CPUQuota=600%`, `MemoryMax=1500M`,
  `Nice=19`, `IOSchedulingClass=idle`. `After=network-online.target`.
- `.env.example`: `LH_DATA_DIR`, `LH_DESKTOP_API_SECRET` (generate 64+ chars),
  `WAFFLE_ML_DEVICE=cpu`, `PORT=3081`, `NODE_ENV=production`. Never a real secret in the
  repo.
- Tests: dry-run output, idempotency markers, unit-file contents (grep for the directives),
  and that no file under `~/.config/LearnHarness Waffle` is referenced as writable during
  install.
- **The standalone payload must carry the ML worker.** `src/server/waffle/ml/worker.ts` is a
  separate entry that `next build` does not trace; `scripts/build-server.mjs` assembles the
  server tree. The host tarball must include that file at its real import path, plus the
  three native packages (`onnxruntime-node`, `sharp`, `@huggingface/tokenizers`) and their
  `asarUnpack` equivalents. If it is missing, every `/api/waffle/ml/*` call 500s on the host
  and nothing else tells you why. Add a smoke step that imports the worker path from the
  assembled server.

### 17.2 — deploy and verify (owner gate)

**Create:** `docs/host-setup.md`; **modify** `README.md` only. Do **not** touch
`docs/waffle.md` (the wave merge appends deviations) and do **not** touch
`mobile/README.md` (segment 18 owns it). Put any deviation in your segment file's
`WAVE:DEVIATION` block instead.

1. **Ask the owner before touching the host.** Then `ssh waffle@100.124.202.57` and run
   `install --dry-run` first, then the real install.
2. Over SSH, `systemctl --user` needs the session bus:
   `export XDG_RUNTIME_DIR=/run/user/$(id -u)` (or prefix every call).
   `loginctl enable-linger waffle` (self-service; if polkit refuses, record the exact
   command for the owner), then `systemctl --user enable --now waffle-host waffle-ml`.
3. Set `LH_DATA_DIR` to a **fresh** directory on the host (the owner chose no migration):
   `/home/waffle/.config/LearnHarness Waffle/data`.
4. **Enable the browser door before you try to pair.** Factory settings ship
   `remoteAccess.enabled: false`, so the listener has not started and there is nothing to
   pair with. On the host's loopback, authenticated with the deployment's
   `LH_DESKTOP_API_SECRET`, `PUT /api/settings/remote` (or write the `remoteAccess` section
   in `settings.json` before first boot) with `enabled: true`, `port: 3081`, and
   `interfaceAddress: "100.124.202.57"`. The write starts the listener immediately. Then
   `GET /api/remote-access` over loopback returns the pairing token (it 404s through the
   listener, by design — do not try to read it from the remote side).
5. From this machine: pair with the host's pairing token, `GET /api/waffle/entries`, `POST`
   one capture, `GET /api/waffle/search` — all 200 with the cookie.
6. Prove the ERP is unaffected: before/after `free -m`, `docker stats --no-stream`,
   `cat /proc/loadavg`, `systemctl --user status waffle-host --no-pager`.
7. Record every number in your segment file's `evidence:` line (not the roll-up).
8. Optionally configure `tailscale serve` for HTTPS (needs the one-time root step); if it
   is refused, record that and rely on the native recorder for voice.

## Pitfalls

- No `sudo` calls in scripts. No `apt`. No system-wide installs.
- `Linger` is what makes user units start at boot; without it the host dies at logout.
- The `.env` file must be mode 600 and never committed.
- `rsync` must exclude `node_modules` (the server dir's needed modules live under
  `resources/server/node_modules` if the build includes them — check `scripts/build-server.mjs`).
- Do not copy the owner's live data from this machine (owner decision Q7).
- The health check must go through the **listener**, not loopback, or it proves nothing.
- If the host's Node 22 is used by accident, the app still runs but differs from the tested
  runtime; assert the version in the install output.

## Acceptance

- `waffle-host` survives `systemctl --user restart` and a full reboot (ask the owner before
  rebooting).
- A paired device fetches and writes through the listener.
- ERP memory/load unchanged within noise; numbers recorded.
- `docs/host-setup.md` is complete enough for the owner to repeat it.
