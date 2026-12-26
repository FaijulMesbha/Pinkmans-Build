# Conductor report — 2026-11-01

Conducted end to end: W0 → W5, sixteen segments, six merges, one red gate repaired twice.
The app-side engine is complete and green at **3406/3406**. W6–W10 were not started.

## Waves merged

| Wave | Segments | Merge commit | Suite |
|---|---|---|---|
| W0 | 02 data layer · 03 parser | `ae0e7aa` | 2697/2697 |
| W1 | 04 recurrence · 05 capture API | `83b4c4b` | 2833/2833 |
| W2 | 06 capture UI · 09 task API | `bc492fb` | 2971/2971 |
| W3 | 07 media · 11 scheduler · 13 academic API | `65e1a7d` | 3101/3101 |
| W4 | 08 ML · 10 task UI · 12 Google Calendar | `444fd71` | 3299/3299 |
| W5 | 14 academic UI · 15 search · 16 insights | `c747f4f` | 3406/3406 |

Every wave ran `tsc` 0, `eslint` 0, and the full suite with no failures. The per-segment
commits and gates are in `waffle-core-progress.md` §1; each segment's detail is in
`progress/seg/<NN>-<slug>.md`.

## Models

| Segment | First | Outcome | Retry |
|---|---|---|---|
| 02–16 (all) | DeepSeek (harness default) | done | — |

Model selection: **unavailable** — this harness exposes no `list_subagent_models` tool and the
`subagent` tool takes no `provider`/`model` argument, so no GLM route could be selected. Every
segment therefore ran on the harness default, DeepSeek V4.1 Flash, which is the approved
fallback. To use the light/heavy split in the next run: **Settings → Subagents → Model selection
→ "Allow agents to choose models for Subagents"**, then select the GLM and DeepSeek models.

## What is now working

- **capture** — one box → entry + parsed task; dates, times, priority, project, labels,
  recurrence; IndexedDB outbox with offline badge, FIFO drain, idempotent replay, 10 s undo.
- **memory** — entries store with `Idempotency-Key` per write, search index + FTS, inbox with
  KL day grouping, entry drawer, activity rows and `waffle-changed` on every mutation.
- **media/OCR** — multipart upload, 2048 px rule, bytes + list routes, drawer strip; OCR text
  and transcripts land in `media` and re-index the owner.
- **ML** — unix-socket worker (embed / ocr / transcribe), job queue with kick + drain,
  provision/status/reindex routes, settings section; capture queues an embedding.
- **tasks** — CRUD, projects/sections/labels/saved views, subtasks, manual order, bulk, board
  with drag, task drawer, quick add, Today (NOW/NEXT/CAPTURED), keyboard registry + chords.
- **reminders** — four reminder kinds, automatic R1 offset, RRULE expansion (fixed and `every!`),
  15 s scheduler tick, notification outbox, `/schedule` `/ack` `/notifications`, quiet hours.
- **Google** — service-account auth, calendar create + ACL, event mapping, push/pull with sync
  tokens, tombstones, conflicts, boot hook, calendar settings section. Live key still pending.
- **academic** — terms/courses/blocks/assessments/readings/lectures, grade computation +
  "what do I need on the rest", academic UI with timetable and grade card.
- **search** — query parser and operators, keyword FTS with substring fallback, semantic mode,
  RRF merge, `/api/waffle/search`, palette top-five results.
- **insights** — weekly stats, resurfacing (Mon/Thu), Today card, Waffle settings section.

## What was skipped, blocked, or re-run

**Re-run / repaired gates (2).** W2 merged red on `tests/chatgpt-connection-ui.test.tsx` (the
settings nav gained the four stub sections) — repaired by segment 06 on its own branch
(`e53556d`). W4 merged red on `tests/waffle-nav.test.tsx` (three assertions still described `/`
as the empty placeholder that segment 10 replaced) — repaired by segment 10 (`243167c`). Both
were ownership-matrix gaps: no segment owns pre-existing tests, so the conductor authorised the
segment that caused the change. Neither needed a design decision.

**Deviations recorded (12, all in `docs/waffle.md` #17–#28).** 04 all-day reminder fires 09:00
local; 09 label routes are `/labels` not `/tags`; 07 adds a media list route; 11 broadcasts
notifications (`device_id` NULL); 13 reconciles task→assessment post-commit; 08 keeps
`enqueueMlJob`'s payload in `model_state` (no schema change); 10 bulk complete/delete fan out
per task; 12 calendar settings via PATCH; 10 palette unbound from ⌘K; 14 adds
`neededOnRemaining` to core `grade.ts`; 15 search bar ships unmounted; 16 Waffle settings via
PATCH.

**Deferred to the owner (2).** 12's live-Google acceptance (service-account key Q-001 is still
pending; everything else is proven against a loopback Google stub). 08's real-model acceptance
(models are downloaded only when the owner presses "Download models"; the hermetic
`WAFFLE_ML_FAKE=1` path proves the same code).

**Conductor interventions (all disclosed).**
1. `src/server/index.ts` and `src/core/index.ts` are named by no ownership row but every
   API/UI segment must append to them. I set `merge=union` for both in the main checkout's
   `$GIT_DIR/info/attributes` so concurrent appends cannot conflict; the attribute is local,
   **not committed** — re-add it on a fresh clone.
2. 08 ran **alone** in its wave (not with 10/12): it installs the pre-approved
   `@huggingface/transformers@4.3.2` / `tesseract.js@7.0.0`, and `node_modules` is hardlinked
   across worktrees. After it finished I materialised the same versions in the main checkout
   with `npm install --no-save --no-package-lock` before `finish W4`, because the post-merge
   `tsc` must resolve them. `package.json` lists both; `package-lock.json` is 08's.
3. Three ownership exceptions, each recorded in the owning segment's Notes: barrel appends;
   `src/core/keyboard.ts` additive entries (10); the single capture→embedding hook in
   `src/server/waffle/entries.ts` (08 calling into 05's file).

**Not started.** W6–W10 (17–21) are `not_started`, as the stop line requires.

## Owner steps to continue

1. **W6 host deployment** — approve work on the ASUS TUF first, then:
   ```bash
   cd /home/waffle/learnharness-rebuild/app
   node docs/superpowers/prompts/_wave.mjs start W6
   ```
   It needs one interactive `sudo tailscale set --operator waffle` on the host.
2. **Google (Q-001)** — create the service-account JSON, give the host a readable path, and put
   the owner Gmail in Settings → Calendar (the ACL step needs both).
3. **ML models** — Settings → ML → "Download models" (~250 MB: e5-small, whisper-base,
   eng.traineddata), then `POST /api/waffle/ml/reindex` to backfill embeddings.
4. **W7–W10** — need the Vivo X200 Pro: APK installed, notification/location permissions,
   then `start W7`, `W8`, `W9`, and finally `W10` (hardening + artifacts).

## Notes for the next conductor

**Resume mechanics.** Worktrees are created by `start` at `../wt/<NN>` and removed by a
successful `finish`. Never re-run `start` for a wave whose manifest exists. `finish` commits
`waves/<W>.json` and then deletes it, so `git status` always shows one ` D` for the manifest
between waves — harmless, and the next `finish` absorbs it. A failed `finish` leaves the merge
commits, the worktrees and the appended deviations in place; fix the cause on the owning
segment's branch and re-run `finish` once.

**Two kit bugs worth fixing.** `_wave.mjs finish` does not maintain the roll-up's §0 header
("Current wave: W0") or its §3 gate log — both are stale. And `parseSeg`'s `^commits:\s*(.*)$`
swallows the following line when `commits:` is empty, so unstarted segments render shifted
columns in the AUTO table. Also: deviation ids must be allocated before spawning — a segment
that reuses its own number collides with an existing row and `finish` silently drops it.

**Known functional gaps carried forward** (each in its segment's Notes):
- `rebuildSearchIndex()` (05) does not project media OCR/transcript text into `extra`; only the
  live media re-index does, so a rebuild drops transcript search until media is reprocessed.
- `GET /api/waffle/entries` returns no linked task, so the Inbox task badge has no task source.
- Board and saved views are components with tests but are **not mounted** — no `/tasks` page is
  in any segment's row; `visibleSidebarViews()` still needs its one-line `nav.tsx` wiring.
- Search bar/results ship unmounted (deviation 27); the palette on Today is the live entry point.
- Palette is unbound from ⌘K (deviation 25) — owner's call versus the model picker.
- Task activity history has no GET; the drawer takes an `activity` prop.
- Subtask reorder is impossible with the current engine (`moveTask` refuses subtasks).
- `notifySettingsSaved("waffle")` is not dispatched — the `SettingsSection` union has no member.
- Insights card does not render on a day that falls through to `EmptySurface`.
- `ml_jobs` has no payload column; a future migration should add it (`model_state` currently
  holds `ml_job_payload:<id>`).
- `src/server/waffle/ml/worker.ts` is deliberately not traced by `next build`; the standalone
  payload for 17 must ship it (or a compiled equivalent) and keep the `asarUnpack` entries.

**Contracts already pinned for the owner-gated waves.** Segment 11's Notes carry the four wire
shapes for 18 (`/schedule` bare array, `/notifications?since`, `/ack`, quiet-hours deferral).
Segment 13's Notes carry `courseBlocks()` for 12; segment 08's carry the `searchSemantic`
contract and the ML worker env switches (`WAFFLE_ML_WORKER`, `WAFFLE_ML_NO_AUTOTICK`).
