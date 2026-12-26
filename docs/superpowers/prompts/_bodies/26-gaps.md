---
# SEGMENT 26 — App-side gap closure

**Prompt id:** `26-gaps` · **Depends on:** 10, 14, 15, 22, 23 · **Unblocks:** 21
**Estimated work:** ~80k tokens · **Why now:** the conductor reports list surfaces that were
built with tests but never mounted, and two data seams the UI needs. They are the difference
between "the engine works" and "the app is finished".

Every item below was verified on the current build before this segment was written.

## Your tasks

### 26.1 — Inbox task badge has a source

**Modify:** `app/api/waffle/entries/route.ts` (and `[id]/route.ts` if needed),
`components/waffle/inbox-list.tsx`.

`GET /api/waffle/entries` returns entries without their linked task, so the Inbox row's task
badge/checkbox has no data. Include a compact `task: { id, completedAt, dueAt } | null` per
entry (one query for the page's ids, not N+1). The Inbox renders the badge from it and the
checkbox completes through the existing task route.

Test: seed an entry + linked task; GET returns the task field; an entry without a task has
`null`; completing through the row flips it.

### 26.2 — mount the board and saved views

**Modify:** `app/tasks/page.tsx`, `components/waffle/tasks-view.tsx`,
`components/waffle/board-view.tsx`, `components/waffle/saved-views.tsx`,
`components/sidebar.tsx`, `components/waffle/nav.tsx`.

- `/tasks` gains a compact **List / Board** toggle in its header. Board reads the project's
  sections (fetch them if the page does not already) and uses the existing `BoardView` drag
  handlers; moving a card calls the existing move route.
- Saved views: a create-from-current-filter affordance and pinned views in the Waffle nav
  block (only when at least one exists, so the quiet sidebar stays quiet). Reorder/hide uses
  the existing pure helpers.
- No new components; this is mounting what exists.

Tests: render pins for the toggle and a saved-view row; the board's column builder receives
the fetched sections; a move still posts once.

### 26.3 — mount the search bar

**Modify:** `app/memory/page.tsx`, `components/waffle/search-bar.tsx`,
`components/waffle/search-results.tsx`, `components/waffle/entry-drawer.tsx`.

The bar ships unmounted (deviation 27). Mount it at the top of `/memory`: debounced input,
Keyword/Meaning toggle, grouped results, selecting one opens the entry drawer (or the task
drawer for a task hit). Keep the palette as-is; the bar is the surface.

Tests: the bar renders and debounces; a result click opens the right drawer; the empty state
is honest when semantic is unavailable.

### 26.4 — task activity history

**Create:** `app/api/waffle/tasks/[id]/activity/route.ts`.
**Modify:** `components/waffle/task-drawer.tsx`.

`GET` returns the task's `activity` rows (newest first, capped), read-only. The drawer's
history block uses it instead of taking an `activity` prop it never receives.

Tests: route returns rows for a task and 404s an unknown id; the drawer renders them.

### 26.5 — insights on the empty surface

**Modify:** `components/waffle/empty-surface.tsx`, `components/waffle/today-view.tsx`.

When Today has no tasks and falls through to `EmptySurface`, the insights card still
renders (compact). One conditional; no layout redesign.

Test: the empty render includes the card.

### 26.6 — settings save signal

**Modify:** `components/settings/controls.tsx` (the `SettingsSection` union),
`components/settings/waffle-section.tsx`.

Add the `"waffle"` member and dispatch `notifySettingsSaved("waffle")` on a successful save,
so the Waffle settings apply without a reload (the other sections already do this).

Test: the existing settings-signal test shape, extended for `waffle`.

### 26.7 — rebuild keeps OCR and transcripts searchable

**Modify:** `src/server/waffle/search-index.ts`.

`rebuildSearchIndex()` currently drops media OCR/transcript text from `extra`; only the live
media re-index writes it, so a rebuild silently loses photo and voice search. Join `media`
for each entry while rebuilding, with the same shape the live path uses.

Test: seed an entry whose media has `ocr_text`/`transcript`, rebuild, and search for a word
that exists only there.

### Deliberately out of scope (record in your Notes)

- **⌘K binding** — the palette is unbound because it collides with the model picker
  (deviation 25). That is the owner's call; do not bind it.
- **Subtask reorder** — `moveTask` refuses subtasks by contract; changing that is an engine
  change, not gap closure.
- **`ml_jobs` payload column** — a future migration; `model_state` still holds the payload.

## Pitfalls

- These are mounts and seams, not redesigns. Reuse the existing components and pure helpers.
- Do not add new fetch waterfalls: one request per surface, batched by the page.
- The sidebar must stay quiet; saved views appear only when they exist.
- Hermetic tests; `waffle-changed` refetch semantics unchanged.
- If a mount needs a prop the component does not have, prefer a small optional prop over a
  fork of the component.

## Acceptance

- Inbox shows and toggles a linked task; `/tasks` has a working board and saved views;
  `/memory` has the search bar; the task drawer shows history; Today's empty state shows
  insights; a settings save applies without reload; a rebuild keeps OCR/transcript search.
- tsc, eslint, and your test files green.
