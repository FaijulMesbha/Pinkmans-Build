# Waffle Core — file ownership and waves

Parallel execution works only because **no two instances ever edit the same file**. This
file is the contract. The executor brief points here; the wave script enforces the parts it
can see (branches, merges, gates).

## The rule

- A segment **owns** the paths listed for it. It may create/edit those and nothing else.
- A segment may **modify** a file owned by an *earlier* segment only when its own task list
  names that file. By then the earlier segment is merged and its owner is gone.
- Shared documents are owned by the **wave merge**, never by a worker:
  `docs/superpowers/progress/waffle-core-progress.md`, `docs/waffle.md`, the design, the
  plan, and anything under `docs/superpowers/prompts/`.
- If you need a file you do not own, stop and report it. Do not "just add one line".

## Shared-file owners

| File | Owner | Why |
|---|---|---|
| `src/core/settings.ts` | **02** (all keys at once) | 08/12/16 would otherwise all add keys |
| `src/core/events.ts` | **05** | adds `waffle-changed`; later segments only emit |
| `components/settings/settings-dialog.tsx` | **06** | registers all sections; 08/12/14/16 only fill their own section file |
| `components/settings/{waffle,calendar,ml,study}-section.tsx` | 06 creates stubs; **08/12/14/16** own one each | no shared nav edits |
| `src/instrumentation.ts` | **11** creates the hook; **12** modifies | sequential (W3 → W4) |
| `app/page.tsx` | **06** creates; **10** modifies | sequential (W2 → W4) |
| `components/waffle/capture-dialog.tsx` | **06** creates; **07** modifies (W3); **10** modifies (W4) | sequential |
| `components/waffle/entry-drawer.tsx` | **06** creates; **07** modifies (W3) | sequential |
| `components/waffle/today-view.tsx` | **10** creates; **16** modifies (W5) | sequential |
| `components/waffle/command-palette.tsx` | **10** creates; **15** modifies (W5) | sequential |
| `mobile/README.md` | **18** | 17 no longer touches it |
| `docs/waffle.md`, the roll-up, design, plan, prompts | **wave merge** | never a worker |
| `scripts/adb-doctor.sh`, `.zcode/**` | **conductor setup** (before W12) | scaffolding, not a segment; 27 owns only `scripts/device-acceptance.mjs` |
| `src/server/waffle/migrations.ts` | **23, 25 append** migration 2/3 | 02 shipped migration 1; later segments append, never edit it |
| `src/core/settings.ts` | **22 appends** `waffle.ocrLanguages` | 02 shipped the block; 22 adds one key |

## Ownership matrix

Paths are relative to the app repo. Tests you create are yours.

| Seg | Owns |
|---|---|
| 02 | `config.ts`, `src/server/waffle/db.ts`, `src/server/waffle/migrations.ts`, `src/server/waffle/backup.ts`, `src/core/settings.ts`, `tests/waffle-db.test.ts`, `tests/waffle-schema.test.ts`, `tests/waffle-backup.test.ts`, `tests/settings-waffle.test.ts` |
| 03 | `src/core/waffle/{types,ids,nlp,capture}.ts`, `tests/waffle-ids.test.ts`, `tests/waffle-nlp-*.test.ts`, `tests/waffle-capture.test.ts` |
| 04 | `src/core/waffle/{recurrence,reminder-time}.ts`, `tests/waffle-rrule-parse.test.ts`, `tests/waffle-recurrence.test.ts`, `tests/waffle-reminder-time.test.ts` |
| 05 | `src/server/waffle/{entries,idempotency,search-index}.ts`, `app/api/waffle/entries/**`, `src/core/events.ts`, `tests/waffle-entries*.test.ts`, `tests/waffle-capture-api.test.ts` |
| 06 | `components/waffle/{nav,empty-surface,capture-dialog,type-chips,inbox-list,entry-drawer,offline-badge}.tsx`, `lib/outbox.ts`, `app/page.tsx`, `app/graph/page.tsx`, `app/inbox/page.tsx`, `app/memory/page.tsx`, `app/globals.css`, `components/sidebar.tsx`, `components/settings/settings-dialog.tsx`, `components/settings/{waffle,calendar,ml,study}-section.tsx` (stubs), `tests/capture-dialog.test.tsx`, `tests/outbox*.test.ts`, `tests/inbox-list.test.tsx`, `tests/waffle-nav.test.tsx` |
| 07 | `src/server/waffle/media.ts`, `app/api/waffle/media/**`, `components/waffle/media-strip.tsx`, `tests/waffle-media*.test.ts`; may modify `components/waffle/{entry-drawer,capture-dialog}.tsx` |
| 08 | `src/server/waffle/ml/**`, `src/server/waffle/embeddings.ts`, `app/api/waffle/ml/**`, `components/settings/ml-section.tsx`, `package.json`, `electron-builder.yml`, `tests/waffle-ml*.test.ts`, `tests/waffle-embeddings.test.ts`, `tests/waffle-ocr.test.ts`; may modify `src/server/waffle/media.ts` |
| 09 | `src/server/waffle/{tasks,projects,labels,views,reminders}.ts`, `app/api/waffle/{tasks,projects,sections,labels,views,reminders}/**`, `tests/waffle-{tasks,task-complete,projects,reminders,task-routes}.test.ts` |
| 10 | `components/waffle/{today-view,task-row,task-list,task-drawer,quick-add,reminder-editor,board-view,saved-views,selection,command-palette}.tsx`, `src/core/waffle/view-model.ts`, `components/keyboard-shortcuts.tsx`, `tests/{view-model,waffle-today,task-drawer,board-view,selection,waffle-keyboard}.test.*`; may modify `app/page.tsx`, `components/waffle/capture-dialog.tsx` |
| 11 | `src/server/waffle/{scheduler,notifications}.ts`, `app/api/waffle/{schedule,ack,notifications}/**`, `src/core/waffle/notify.ts`, `src/instrumentation.ts`, `tests/waffle-{scheduler,notifications,quiet-hours,schedule-route}.test.ts` |
| 12 | `src/server/waffle/gcal/**`, `app/api/waffle/calendar/**`, `components/settings/calendar-section.tsx`, `tests/gcal-*.test.ts`; may modify `src/instrumentation.ts` |
| 13 | `src/server/waffle/academic.ts`, `src/core/waffle/grade.ts`, `app/api/waffle/academic/**`, `tests/waffle-{academic,academic-link,grade,readings,academic-routes}.test.ts` |
| 14 | `app/academic/**`, `components/waffle/academic/**`, `components/settings/study-section.tsx`, `tests/academic-*.test.*` |
| 15 | `src/server/waffle/search.ts`, `src/core/waffle/{query,fusion}.ts`, `app/api/waffle/search/**`, `components/waffle/{search-bar,search-results}.tsx`, `tests/waffle-search*.test.ts`, `tests/search-ui.test.ts`; may modify `components/waffle/command-palette.tsx` |
| 16 | `src/server/waffle/insights.ts`, `src/core/waffle/resurface.ts`, `app/api/waffle/insights/**`, `components/waffle/insights-card.tsx`, `components/settings/waffle-section.tsx`, `tests/waffle-{insights,resurface}.test.ts`, `tests/insights-card.test.tsx`; may modify `components/waffle/today-view.tsx` |
| 17 | `scripts/host/**`, `docs/host-setup.md`, `README.md`, `tests/host-scripts.test.ts` |
| 18 | `mobile/package.json`, `mobile/android/app/build.gradle`, `mobile/android/app/src/main/AndroidManifest.xml`, `mobile/android/app/src/main/java/com/waffle/learnharness/{MainActivity,Alarms,BootReceiver}.java`, `mobile/www/app/*`, `mobile/www/index.html`, `mobile/README.md`, `mobile/tests/*` |
| 19 | `mobile/android/app/src/main/java/com/waffle/learnharness/{MainActivity,AudioCapture}.java`, `mobile/android/app/src/main/AndroidManifest.xml`, `mobile/www/app/*`, `mobile/www/index.html`, `mobile/tests/*` |
| 20 | `mobile/android/app/src/main/java/com/waffle/learnharness/{widget,tile}/**`, `Geofences.java`, `Alarms.java`, `mobile/android/app/build.gradle`, `mobile/android/app/src/main/AndroidManifest.xml`, `mobile/android/app/src/main/res/**`, `mobile/tests/*` |
| 21 | `README.md`, `docs/architecture.md`, `HANDOFF.md`, `docs/host-setup.md`, `mobile/README.md`, artifacts; may request `docs/waffle.md` rows through its segment file |
| 22 | `src/core/waffle/normalize.ts`, `src/core/settings.ts` (append `waffle.ocrLanguages`), `src/server/waffle/{search-index,search}.ts`, `src/core/waffle/query.ts`, `src/server/waffle/ml/{ocr-worker,provision}.ts`, `app/globals.css`, `components/waffle/{entry-drawer,inbox-list,capture-dialog,task-row,task-drawer,search-results,media-strip}.tsx`, `components/{chat,md-blocks}.tsx`, `tests/waffle-normalize.test.ts`, `tests/waffle-arabic-search.test.ts`, `tests/waffle-rtl.test.tsx`, `tests/waffle-multilingual-embeddings.test.ts` |
| 23 | `src/server/waffle/migrations.ts` (append migration 2), `src/server/waffle/materials.ts`, `src/server/waffle/academic.ts`, `src/server/waffle/search-index.ts`, `src/core/waffle/types.ts`, `src/agent/subagents/source-parse.ts`, `app/api/waffle/materials/**`, `components/waffle/academic/{materials-tab,course-page}.tsx`, `components/waffle/search-results.tsx`, `tests/waffle-materials*.test.ts`, `tests/waffle-source-rtl.test.ts` |
| 24 | `src/core/contracts/chat.ts`, `src/core/waffle/language.ts`, `src/server/chats.ts`, `src/server/settings-body.ts`, `app/api/chats/[id]/settings/route.ts`, `app/api/chats/route.ts`, `src/agent/teacher-agent.ts`, `app/chat/new/page.tsx`, `components/chat.tsx`, `components/waffle/academic/course-page.tsx`, `tests/chat-language*.test.ts` |
| 25 | `src/core/waffle/study-plan.ts`, `src/server/waffle/study-plan.ts`, `src/server/waffle/migrations.ts` (append migration 3), `app/api/waffle/academic/study-plan/**`, `components/waffle/academic/{study-plan-panel,materials-tab,course-page}.tsx`, `tests/waffle-study-plan*.test.ts` |
| 27 | `public/manifest.webmanifest`, `public/icons/**`, `app/layout.tsx`, `app/globals.css`, `components/sidebar.tsx`, `components/waffle/{nav,capture-dialog,entry-drawer,task-drawer,board-view,search-bar,search-results,today-view}.tsx`, `app/{page,tasks/page,memory/page,inbox/page}.tsx`, `components/settings/remote-devices-section.tsx`, `src/server/remote-access.ts` (inline pairing page only), `scripts/{make-icons,device-acceptance}.mjs`, `docs/device-acceptance.md`, `tests/{waffle-tablet,waffle-pwa,waffle-pairing-help,device-acceptance}.test.*` |
| 26 | `app/api/waffle/entries/route.ts`, `app/api/waffle/tasks/[id]/activity/route.ts` (new), `app/tasks/page.tsx`, `components/waffle/{tasks-view,board-view,saved-views,search-bar,search-results,inbox-list,entry-drawer,task-drawer,empty-surface,today-view,insights-card,nav}.tsx`, `components/sidebar.tsx`, `components/settings/{controls,waffle-section}.tsx`, `src/server/waffle/search-index.ts`, `app/memory/page.tsx`, `tests/*` for the above |

18–20 run in the **mobile** repo, which is separate. They are serial (18 → 19 → 20), so they
need no worktree: run them directly in `mobile/` after the app-side wave that unblocks them.
They **may run at the same time as an app wave** — different repos, different trees — which is
how the finish plan overlaps the phone work with the tablet/hardening work.

## Waves

| Wave | Segments | Runs in |
|---|---|---|
| W0 | 02, 03 | app (2 worktrees) |
| W1 | 04, 05 | app (2) |
| W2 | 06, 09 | app (2) |
| W3 | 07, 11, 13 | app (3) |
| W4 | 08, 10, 12 | app (3) |
| W5 | 14, 15, 16 | app (3) |
| W6 | 17 | app (1) — owner gate |
| W7 | 22 multilingual text core | app (1) |
| W8 | 23 course material | app (1) |
| W9 | 24 language-aware teaching | app (1) |
| W10 | 25 study-plan import | app (1) |
| W11 | 26 app-side gap closure | app (1) |
| W12 | 21 hardening (app-side) | app (1) — **resumed by the conductor** |
| W13 | 27 device parity (tablet, PWA, acceptance) | app (1) — **concurrent with W12 and 19** |
| W14 | 19 Android capture/voice | mobile — **concurrent with W12/W13** |
| W15 | 20 Android widget/geofence | mobile |

Width is capped at **two app instances plus one mobile instance** on this laptop (7.6 GB of
RAM): each app instance typechecks and runs tests, and Gradle adds ~1.5 GB when it builds.
Run Gradle with `--no-daemon -Dorg.gradle.jvmargs=-Xmx1536m` so the mobile side cannot push
the app instances into swap. 18 is already code-complete and merged in `mobile/`; its
acceptance is the conductor's step 7, not a wave.

### Concurrency rules for the finish run

- `_wave.mjs start` refuses a dirty main tree. Start W12 (21) and W13 (27) **before** you
  create any other change in `app/`, and commit the conductor's own edits first.
- `finish` merges into `waffle/main` and runs the full suite. Finish **one app wave at a
  time** (`finish W12`, then `finish W13`); never run two finishes at once.
- The mobile work commits directly to `mobile/main`; it shares no file with the app waves.

### Why these waves

- `02` (DB/settings) and `03` (pure parser) touch nothing in common.
- `04` (pure recurrence) and `05` (entries API) are the next pair; both need only 02/03.
- `06` (UI shell) and `09` (task server) are disjoint; 06 needs 05, 09 needs 04.
- `07`, `11`, `13` are media, scheduler, academic API — no file in common.
- `08`, `10`, `12` are ML, task UI, Google — no file in common.
- `14`, `15`, `16` are academic UI, search, insights — disjoint except the files 10 left
  behind, which each segment alone modifies.
- `17` deploys; `18` needs `17`; `19` needs `18`; `20` needs `19`; `21` needs all.

## Merge protocol (`_wave.mjs finish`)

1. Verify every segment file in the wave says `status: done`. A `blocked` segment stops the
   wave.
2. Merge branches in wave order into `waffle/main` (`--no-ff`). A conflict is a bug in this
   matrix: stop, print the files, do not resolve.
3. Append every `WAVE:DEVIATION` block from the segment files to `docs/waffle.md`.
4. Regenerate the roll-up's auto table from the segment files.
5. Run the full gates (`tsc`, `eslint`, the whole suite). Red stops the wave after the merge
   commits; the merge commit stays so nothing is lost.
6. Commit the docs, remove the worktrees, keep the branches for audit.

The full suite runs **once per wave**, not once per task. That is the deliberate cost of
parallelism and it is recorded in the roll-up's decision log.
