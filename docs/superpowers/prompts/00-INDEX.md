# Waffle Core — the hand-off kit

Everything an executor needs. One segment per prompt, several segments per wave, one merge
command per wave.

## The artifacts

| File | What it is | Who reads it |
|---|---|---|
| `../specs/2026-11-01-waffle-core-design.md` | the approved design (frozen) | every executor |
| `../plans/2026-11-01-waffle-core-plan.md` | tasks, interfaces, tests | every executor, for its segment |
| `../specs/2026-11-01-waffle-language-addendum.md` | Arabic/Malay + materials + study plan (segments 22–25) | executors of W7–W10 |
| `OWNERSHIP.md` | **who may touch which files** + the wave plan | every executor, first |
| `../progress/waffle-core-progress.md` | roll-up: status, waves, decisions, blockers | the owner and the merge |
| `../progress/seg/*.md` | one status file per segment (written by its worker) | each worker |
| `_wave.mjs` | creates worktrees, merges, gates, updates the roll-up | you, once per wave |
| `CONDUCTOR.md` | **one paste to run W0–W5 unattended** | you, once |
| `CONDUCTOR-FINISH.md` | **one paste to finish everything left (Z-code)** | you, once |
| `ZCODE-KIT.md` | **one setup prompt**: superpowers + ponytail + caveman + graphify + Jev (10 levels, bash gate), MCP, adb | you, before the paste |
| `NN-<slug>.md` | one paste-ready prompt per segment | one executor each |

## Running a wave

```bash
cd /home/waffle/learnharness-rebuild/app

# 1. set up: one git worktree per segment in this wave, node_modules hardlinked
node docs/superpowers/prompts/_wave.mjs start W0

# 2. it prints lines like:
#      02  cd /home/waffle/learnharness-rebuild/wt/02
#          paste: .../prompts/02-data-layer.md
#    Start ONE instance per line, with that working directory, and paste that prompt.
#    The instances run at the same time and cannot see each other.

# 3. when every segment file says "status: done":
node docs/superpowers/prompts/_wave.mjs finish W0
```

`finish` merges the branches, appends deviation rows to `docs/waffle.md`, regenerates the
roll-up table, runs `tsc` + `eslint` + the **full suite once**, commits the docs, and removes
the worktrees. It refuses to merge if any segment is not `done`.

`--dry-run` on either command prints what it would do without touching anything.

## Waves and order

| Wave | Segments | Width |
|---|---|---|
| W0 | 02 data layer ∥ 03 parser | 2 |
| W1 | 04 recurrence ∥ 05 capture API | 2 |
| W2 | 06 capture UI ∥ 09 task API | 2 |
| W3 | 07 media ∥ 11 scheduler ∥ 13 academic API | 3 |
| W4 | 08 ML ∥ 10 task UI ∥ 12 Google Calendar | 3 |
| W5 | 14 academic UI ∥ 15 search ∥ 16 insights | 3 |
| W6 | 17 host deployment | 1 |
| W7 | 22 multilingual text core (Arabic + Malay) | 1 |
| W8 | 23 course material (book/slides upload) | 1 |
| W9 | 24 language-aware teaching and quizzes | 1 |
| W10 | 25 study-plan import | 1 |
| W11 | 26 app-side gap closure | 1 |
| W12 | 21 hardening (app-side, AppImage) | 1 |
| W13 | 27 device parity (tablet, PWA, acceptance) | 1 — concurrent with W12 |
| W14 | 19 Android capture/voice | 1 — mobile, concurrent |
| W15 | 20 Android widget/geofence | 1 — mobile |

**27 segment instances, 16 waves.** That is the honest arithmetic: parallelism removes the
serial waiting, not the number of instances. Width is capped at **two app instances plus one
mobile instance** because this laptop has 7.6 GB of RAM and each instance typechecks and
tests. W7–W11 are the language work (one segment each, sequential); the finish run overlaps
W12 (21), W13 (27) and W14 (19), then runs W15 (20).

W13–W15 are the device work: 27 in `app/` (a worktree), 19 and 20 in `mobile/` (its own git
repo, serial). `_wave.mjs` prints the path to start each in.

## The rules that make it mergeable

- **Ownership is exclusive.** `OWNERSHIP.md` lists each segment's files. A worker that
  needs a file it does not own stops and reports.
- **One status file per segment.** Workers never edit the roll-up, `docs/waffle.md`, the
  design, the plan, or the prompts; the merge owns those.
- **No history surgery.** Workers may `git add <explicit paths>`, `git commit`, `status`,
  `diff`, `log` — nothing else.
- **Full gates at the merge, not per task.** Workers run `tsc`, `eslint` and their own test
  files; the wave merge runs the whole suite once. This is decision D-010 in the roll-up.
- **A conflict is a bug**, not something to hand-resolve: it means two segments claimed the
  same file. Stop and fix the matrix.

## Cache behaviour

Every prompt begins with the same executor brief (byte-identical), so the provider's prefix
cache hits across segments. The only variable part is the segment body at the tail. Each
body also carries a one-line worktree path (or the mobile-repo path for 18–20), injected by
`_build.mjs`.

- Edit `_preamble.md` or `_bodies/NN-*.md`, then `node _build.mjs` here.
- Never hand-edit a generated `NN-*.md`.

## What the prompts enforce

- Read `AGENTS.md` first (no guessing; read the bundled Next.js 16 docs).
- Read `OWNERSHIP.md`, the design, the plan, **your segment file**, and every dependency's
  segment file (each must say `done`).
- Resume at the first unticked task; never redo a finished segment.
- Test first; commit per task; explicit `git add`.
- Update only your segment file, in its machine-readable format.
- Stop and record a blocker instead of inventing a decision.

## Owner gates

- **W6 / 17.2** — anything executed on the ASUS host asks first.
- **12.x** — the live Google check needs the service-account JSON key; code and tests ship
  without it.
- **18–20** — installing the APK and granting notification/location permissions on the X200
  Pro.
- Any new dependency, schema change, or public-interface change not in the plan.

## If a segment is blocked

The worker writes the question into `progress/seg/<NN>-<slug>.md` under `## Blocked`, sets
`status: blocked`, and stops. Answer it there, set the status back to `in_progress` (or let
the worker do it), and re-run the **same** prompt in the same worktree — it resumes at the
first unticked task. The wave's `finish` refuses to merge until every segment is `done`.
