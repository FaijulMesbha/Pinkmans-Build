---
# SEGMENT 10 — Task UI: Today, tasks, board, drawers

**Prompt id:** `10-task-ui` · **Depends on:** 06, 09 · **Unblocks:** 14, 16
**Estimated work:** ~150k tokens · **Plan:** "Segment 10"

## Why

The daily driver. Today must be calm — a short NOW list, the week ahead, recent captures,
and nothing that scolds. The task surfaces must be fast to scan and keyboard-complete.

## Your tasks

### 10.1 — the view model, Today, the task list

**Create:** `src/core/waffle/view-model.ts`, `components/waffle/today-view.tsx`,
`task-row.tsx`, `task-list.tsx`; **modify** `app/page.tsx`;
`tests/view-model.test.ts`, `tests/waffle-today.test.tsx`.

`view-model.ts` is pure: it takes tasks (+ projects, labels, now) and returns
`{ now: TaskRow[]; next: DayGroup[]; }`, sorted by (priority, due time), capped at 7 for
NOW, grouped by local day for NEXT, with the human labels ("Overdue", "Today", "Tomorrow",
"Fri 7 Nov"). This is where all sorting/grouping/filtering lives; components render it.

Today renders, in order: `NOW`, `NEXT`, `CAPTURED` (last three entries, faded), then a slot
for `RESURFACED` (segment 16). No red counts, no "you have 40 tasks", no streak. Overdue
rows get a `Reschedule` action (tomorrow / next evening / pick a day) that calls the bulk
route.

### 10.2 — task drawer, quick add, reminders editor

**Create:** `components/waffle/task-drawer.tsx`, `quick-add.tsx`, `reminder-editor.tsx`;
**modify** `components/waffle/capture-dialog.tsx`; `tests/task-drawer.test.tsx`.

- The drawer edits every field from design §8.4 and saves once on blur/close, not per
  keystroke. Show reminders in human text ("30 min before", "at 17:00").
- Quick add is the same dialog as capture with the Task chip preselected (it already exists
  from segment 06); do not fork a second component — extend it.
- Subtasks: add/remove/reorder under the parent, one level.
- A "Complete" action and an "Uncomplete" state.

### 10.3 — board, saved views, selection, drag

**Create:** `components/waffle/board-view.tsx`, `saved-views.tsx`,
`components/waffle/selection.ts`; **modify** `task-list.tsx`;
`tests/board-view.test.tsx`, `tests/selection.test.ts`.

- Board columns = the sections of the selected project; cards = task rows.
- Drag and drop with pointer events (no new library): a card drag calls `moveTask` once on
  drop, with an optimistic update and rollback on error.
- Selection: shift-click range, `⌘/Ctrl-click` toggle, a bulk bar (complete, reschedule,
  label, move, delete) that calls `/tasks/bulk` once.
- Saved views: create from the current filter, pin to the sidebar, reorder, hide.

### 10.4 — keyboard and the command palette

**Create:** `components/waffle/command-palette.tsx`; **modify**
`components/keyboard-shortcuts.tsx`; `tests/waffle-keyboard.test.ts`.

- Registry entries: `Q` quick add, `⌘⇧Space` capture, `G then T/I/M/A` navigate,
  `E` edit, `Space` complete, `⌫` delete with undo, `?` help.
- The palette lists Capture / Navigate / Complete / Reschedule and runs them.
- Never fire while an input/textarea is focused, except Escape.

## Pitfalls

- `renderToStaticMarkup` needs `(globalThis as …).React = React;` before importing.
- No `window` at module scope. No `useLayoutEffect` warnings on SSR.
- Drag-and-drop must work with touch (pointer events, not HTML5 DnD) — the tablet matters.
- Don't invent a chart library; the board is divs.
- Keep the 4 px rhythm; row heights are multiples of 4.
- Mobile: at 390 px the drawer becomes full-width and the board becomes one column.
- Do not build search here; segment 15 adds the bar.

## Acceptance

- Create, edit, complete, reschedule, move and delete a task with the keyboard only.
- Today with 3 overdue + 5 today + 10 this week renders calmly at 390 px and 1280 px.
- Full gates green.
