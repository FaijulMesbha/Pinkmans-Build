# Segment 10 — Task UI

status: done
commits: 6aad2a4, e7c3db9, 951a534, 6d50360
gates: tsc=0 eslint=0 tests=105/105 (view-model 23, waffle-today 10, task-drawer 19, selection 20, board-view 15, waffle-keyboard 18)
evidence: node node_modules/tsx/dist/cli.mjs --test tests/view-model.test.ts tests/waffle-today.test.tsx tests/task-drawer.test.tsx tests/selection.test.ts tests/board-view.test.tsx tests/waffle-keyboard.test.ts -> 105/105; node node_modules/typescript/bin/tsc --noEmit -> 0; node node_modules/eslint/bin/eslint.js . -> 0; keyboard-toggle-sidebar + render-settings 31/31

## Tasks

- [x] 10.1 Today (real), task list, grouping
- [x] 10.2 Task drawer, quick add, reminders editor
- [x] 10.3 Board, saved views, bulk, drag
- [x] 10.4 Keyboard + command palette

## Notes

**What landed.**
- `src/core/waffle/view-model.ts` (appended to `src/core/index.ts`, pure): `buildToday` ->
  `{ now, nowMore, next }` (NOW = overdue + due today, sorted by (priority, due instant,
  order), capped 7 with the tail for "show all"; NEXT = the 7 local days after today,
  grouped, labels "Today"/"Tomorrow"/"Sat 7 Nov"). Also `buildTaskRows` (general list
  rows incl. undated), `compareRows`, `isOverdue`, `localDayKey`/`shiftDayKey`/
  `humanDayLabel`/`clockLabel`, `reschedulePatch` (tomorrow / next evening 19:00 / pick a
  day — timed tasks keep their clock, all-day stays local midnight), `reminderHumanText`
  ("30 min before", "at 17:00", "tomorrow at 17:00", "every 2 weeks"), `compileTaskView`/
  `applyTaskView` (the saved-view compiler: project/labels/priorities/due range/q/
  completed; junk types dropped), `localDateTimeFields`/`localInstant` (drawer fields).
- `components/waffle/task-row.tsx` (`TaskRowView`): checkbox, 6 px priority dot (bg-p1…p4),
  3 px project colour rail (inline project colour), title, label chips, mono due stamp,
  and — only on an overdue row — a native `<details>` Reschedule menu. Row heights are
  min-h-9 (36 px, 4 px rhythm).
- `components/waffle/task-list.tsx` (`TaskList`, `BulkBar`, bulk request builders),
  `selection.ts` (pure shift-range/⌘-toggle arithmetic), `today-view.tsx`
  (`TodayView` presentational + `TodaySurface` connected), `task-drawer.tsx`,
  `reminder-editor.tsx`, `quick-add.tsx`, `board-view.tsx`, `saved-views.tsx`,
  `command-palette.tsx`.
- `app/page.tsx` now renders `<TodaySurface />` (dynamic stays).
- `components/waffle/capture-dialog.tsx` extended (not forked): `CaptureProvider` reads
  the project/label vocabularies on open (`fetchCaptureVocab`) and passes them to the
  dialog, so the live preview can name `#math201`/`@campus`; `CaptureDialog` accepts
  `projects`/`labels`. Quick add renders the same body with the Task chip preselected.
- `components/keyboard-shortcuts.tsx`: `jump-graph` -> `/graph` (06's handoff), new
  actions dispatch `lh:kbd-quick-add` / `lh:kbd-capture` / `lh:kbd-edit-task` /
  `lh:kbd-complete-task` / `lh:kbd-delete-task`, G-then-T/I/M/A chords (1.5 s),
  `ACTION_ROUTES` exported so navigation is pinned, Space/Backspace claimed (and skipped
  when a button/link/summary has focus), Escape/typing guard unchanged.
  `src/core/keyboard.ts` was touched (approved ownership gap, see below): new KeyActions,
  `eventBinding(" ")` -> `"space"`, `chordParts`/`chordPrefixes`/`actionForChord`.

**Contracts the next segments consume (names are final).**
- `today-view.tsx` (segment 16 modifies this file): render order is NOW, NEXT, CAPTURED,
  RESURFACED; `TodayView` takes `resurfaced?: ReactNode` and renders the heading +
  "Nothing resurfaced." until segment 16 supplies the card. Keep the order; the model is
  rebuilt per fetch, not per render.
- `command-palette.tsx` (segment 15 modifies this file): `COMMAND_PALETTE_EVENT =
  "lh:kbd-command-palette"`, `paletteCommands(context)` (pure), `PALETTE_GROUPS`,
  `filterCommands`, `CommandPalette({open, commands, onClose})`, `CommandPaletteHost`.
  Add search commands; do not rename the event.
- `saved-views.tsx` (the sidebar wiring is still open): `visibleSidebarViews(views)` is
  what nav.tsx should render (pinned + not hidden, sorted by `sort`), `savedViewConfig`,
  `reorderedViews`, `withHidden`/`withPinned`, `createSavedView`/`patchSavedView`.
- `quick-add.tsx`: `QUICK_ADD_CHIP = "capture"`, `QuickAddBody`, `QuickAddDialog`,
  `requestQuickAdd()`; the keyboard event name is the capture dialog's own constant.
- `capture-dialog.tsx`: `fetchCaptureVocab(fetchImpl?)`, `CaptureProvider` vocabulary
  refresh, `CaptureDialog({chip, projects, labels, onClose})`.

**Ownership-matrix gaps (conductor-approved, additive, never reordered).**
1. `src/core/index.ts`: one appended line `export * from "./waffle/view-model.ts";`
   (merge=union) so components/app reach the model through the one barrel.
2. `src/core/keyboard.ts`: pre-existing upstream file owned by no segment in the matrix;
   no other wave segment touches it. Appended actions + the space normalisation + chord
   helpers, exactly as approved. If the merge dislikes it, only these additive lines are
   involved.

**Known gaps / decisions a later segment must pick up.**
1. **⌘K** — WAVE:DEVIATION 25: the palette ships UNBOUND (`lh:kbd-command-palette`); the
   model picker keeps mod+k. Segment 15 (or the owner) decides the rebind.
2. **Bulk complete/delete/move** — WAVE:DEVIATION 23: 09's `/tasks/bulk` takes only a
   TaskPatch, so reschedule/label are one bulk call while complete (`/complete`) and
   delete (`DELETE /tasks/[id]`) and move (`/move`) fan out with `Promise.all`.
3. **Sidebar saved views** — `components/waffle/nav.tsx` is segment 06's file and is not
   in this segment's task list, so the nav still renders no projects/saved views. The
   manager + `visibleSidebarViews` are ready; wiring is a one-line change in nav.tsx.
4. **Task activity history** — segment 09 writes `activity` rows but exposes no GET; the
   drawer renders an `activity` prop and an honest "No activity yet." until a route exists.
5. **Subtask reorder** — impossible with the current engine: `moveTask` refuses a subtask
   ("a subtask moves with its parent") and no route patches `orderKey`. The drawer ships
   add/remove under the parent; reorder needs a store method.
6. **Board and saved-views manager are not mounted on a route** — no `/tasks` page is in
   this segment's ownership row (only `app/page.tsx` may be modified). They are exported
   components with SSR/handler tests, ready for the page that owns them.
7. **The active task** for `E`/`Space`/`⌫` is the last clicked row, else the first NOW row
   (then the first NEXT row). The brief lists no row-navigation keys; with Tab dead there
   is no pointer-free way to walk rows, so this is the honest default.
8. **Delete** — `⌫` hides the row and hard-deletes after `DELETE_UNDO_MS = 10_000`; Undo in
   the `today-deleted` status row cancels the timer (the row reappears on refresh). The
   drawer's Delete is an immediate soft delete (archive). No un-archive route exists.
9. **Reminders** are row writes: add/remove is immediate (`POST`/`DELETE
   /api/waffle/reminders`, idempotency key on POST); the task FIELDS save once on
   blur/close (`taskDraftPatch` returns null when unchanged).
10. **Bulk reschedule normalises to one instant** (one patch for all ids): tomorrow/picked
    day = all-day, next evening = 19:00 local.
11. **Palette has a fifth group, Move** (sections of the active task) — added because the
    acceptance needs keyboard-only move and the brief's four groups do not cover it.

**Verification.** My six files: 105/105. Also ran the pre-existing files my registry edit
touches: `tests/keyboard-toggle-sidebar.test.ts` + `tests/render-settings.test.tsx` ->
31/31. `tsc --noEmit` 0, `eslint .` 0. Did not run the full suite (conductor runs it).

## Blocked
(nothing)

## Deviations

<!-- WAVE:DEVIATION
id: 23
decision: The multi-select bulk bar reschedules and labels with one `/tasks/bulk` call, but completes, deletes and moves tasks with one request per task (`/tasks/:id/complete`, `DELETE /tasks/:id`, `/tasks/:id/move`) via Promise.all.
reasoning: Segment 09's `/tasks/bulk` accepts only a `TaskPatch`, which has no completion or archive field, so the brief's "the bulk bar calls /tasks/bulk once" is unimplementable for complete/delete/move without changing the task store or route (segment 09 owns both and is already merged). Per-task writes still produce one `waffle-changed` each; the route shapes are the existing public API.
when: 2026-11-01
-->

<!-- WAVE:DEVIATION
id: 25
decision: The command palette is not bound to ⌘K; it opens on the unbound `lh:kbd-command-palette` event, and the upstream `open-model-picker` keeps mod+k. The owner decides the rebind.
reasoning: Design §8.4/§12.4 assigns ⌘K to the command palette, but the pre-existing keyboard registry binds mod+k to the chat model selector and the segment brief's 10.4 registry list omits the palette key. The brief is the instructed authority for this segment and the conductor approved leaving the existing binding untouched; stealing a shipped shortcut without an owner decision would regress the chat surface. Segment 15 already modifies command-palette.tsx (search) and can bind it once the owner chooses.
when: 2026-11-01
-->
