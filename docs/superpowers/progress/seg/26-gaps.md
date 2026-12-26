# Segment 26 — App-side gap closure

status: done
commits: 0286fdd, df5d3be, 6ce4fd4, 1eb7d0f, 2bd6416, 2c4c9de, 8ea2440, d8cacb8
gates: tsc=0 eslint=0 tests=39/39 (26.1 5, 26.2 8, 26.3 8, 26.4 7, 26.5 3, 26.6 4, 26.7 4)
evidence: NODE_ENV=test node node_modules/tsx/dist/cli.mjs --test tests/waffle-inbox-task.test.tsx tests/tasks-mount.test.tsx tests/memory-search.test.tsx tests/waffle-task-activity.test.tsx tests/waffle-empty-insights.test.tsx tests/settings-waffle-signal.test.ts tests/waffle-rebuild-media.test.ts -> 39/39; node node_modules/typescript/bin/tsc --noEmit -> 0; node node_modules/eslint/bin/eslint.js . -> 0. Acceptance: an Inbox row shows and completes its linked task; /tasks mounts the board (drop posts once) and saved views; /memory mounts the search bar; the task drawer reads its activity; empty Today keeps the insights card; a Waffle save dispatches the signal; a rebuild keeps OCR/transcript search.

## Tasks

- [x] 26.1 Entries list includes the linked task (Inbox badge source)
- [x] 26.2 Mount the board and saved views on /tasks
- [x] 26.3 Mount the search bar on /memory
- [x] 26.4 GET task activity history + drawer
- [x] 26.5 Insights on the empty Today surface
- [x] 26.6 notifySettingsSaved("waffle") + SettingsSection member
- [x] 26.7 rebuildSearchIndex keeps media OCR/transcript text

## Notes

**What each task changed**

- **26.1** `GET /api/waffle/entries` now returns each entry with a compact
  `task: { id, completedAt, dueAt } | null`. The lookup is
  `entryTaskLinks()` — ONE `WHERE entry_id IN (…)` for the page's ids, never
  N+1. The Inbox row's badge/checkbox render from it, and the checkbox POSTs
  the existing `tasks/:id/complete` route (now with the required
  `Idempotency-Key`). The entry drawer no longer receives the compact link;
  it keeps its full-`Task` prop for the surfaces that can supply one.
- **26.2** `/tasks` has a compact **List / Board** toggle in its header.
  Board uses segment 10's `BoardView` with the sections the page already
  fetched; a drop calls the existing `move` route through
  `moveTaskOnBoard()` (one request; rollback on refusal). Saved views are
  mounted beside the list: create from the current (empty) filter, click to
  apply the saved filter (`compileTaskView`/`applyTaskView`), pin/hide/
  reorder through `patchSavedView` + the pure helpers. The Waffle nav block
  fetches `/api/waffle/views`, listens to `waffle-changed` (250 ms debounce)
  and passes `visibleSidebarViews()` only — so the sidebar stays quiet until
  a pinned view exists.
- **26.3** `/memory` renders the segment-15 `SearchBar` at the top (debounced
  input, Keyword/Meaning toggle, grouped results, entry/task drawer) above
  the unchanged collections placeholder. The bar/results/drawer needed no
  change — they already owned those behaviours; the gap was the missing page.
- **26.4** New read-only `GET /api/waffle/tasks/:id/activity` returns a bare
  array of `{ at, kind }` (newest first, capped at 50; 404 unknown task).
  `TaskDrawer` fetches it on open (and when the completion stamp changes) and
  renders it through the exported `TaskActivityList`; the `activity` prop
  remains the SSR/test seam and wins when non-empty. `taskActivityLabel()`
  turns `task.*` kinds into human text.
- **26.5** `EmptySurface` gained an optional `insights` slot (one compact card
  under the quiet line); the connected Today fallback passes the same
  `InsightsCardHost` the full view mounts.
- **26.6** `SettingsSection` gained `"waffle"`; `saveWaffleSettings()` PATCHes
  the one route and calls `notifySettingsSaved("waffle")` only when the
  response is ok. A refused/thrown write notifies nothing.
- **26.7** `rebuildSearchIndex()` now re-derives each owner's media text with
  the live path's projection (`ocr_text ?? transcript`, one line per
  attachment) in ONE media read, for entries AND tasks. A rebuild no longer
  drops photo/voice search.

**Ownership exceptions** (see WAVE:DEVIATION 38): the two store reads and the
union member live in segment 05/09/fix-wave files because the routes may not
contain SQL and the union is not in `controls.tsx`. Nothing else outside 26's
row changed.

**Gates also re-ran green** for the surfaces I touched, not the full suite:
`tests/inbox-list.test.tsx`, `tasks-view`, `board-view`, `task-drawer`,
`waffle-today`, `waffle-nav`, `search-ui`, `settings-signal`,
`settings-waffle`, `render-settings` -> 134/134; `waffle-search`,
`waffle-arabic-search`, `waffle-materials` -> 45/45.

**Known gaps carried forward (deliberately out of scope here)**

- **⌘K binding** — the palette is unbound (deviation 25); owner's call. The
  `/memory` bar is now the mounted search surface.
- **Subtask reorder** — `moveTask` refuses subtasks by contract; engine work.
- **`ml_jobs` payload column** — future migration; `model_state` still holds
  the payload.
- **`/views/:id` has no page** — the pinned nav rows render and link there
  (the href predates this segment), but no segment owns that page; until one
  does, applying a saved view happens from the `/tasks` manager.
- **`/tasks` has no project picker**, so Board groups by every fetched
  section (the design's project-scoped board needs a selector that does not
  exist yet).

## Blocked

(nothing)

## Deviations

See the WAVE:DEVIATION block below (id 38).

<!-- WAVE:DEVIATION
id: 38
decision: Segment 26 added three small reads outside its ownership row — `entryTaskLinks` in segment 05's `src/server/waffle/entries.ts`, `listTaskActivity` in segment 09's `src/server/waffle/tasks.ts`, and the `"waffle"` member to `SettingsSection` in `components/settings-signal.ts` (where the union actually lives, not `controls.tsx`) — rather than putting SQL in a route.
reasoning: The repository law that routes compose `src/server/waffle/*` and never contain SQL leaves no other seam: the entries list needs one query for the page's ids, the activity route needs the task's rows, and the settings union is a one-line type member in a file the brief misnamed. Segments 05/09/fix-wave were already merged and W11 runs as a single worktree, so these edits cannot conflict; every other change stayed inside 26's ownership row.
when: 2026-11-01
-->
