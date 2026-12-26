---
# SEGMENT 09 — Task engine API

**Prompt id:** `09-task-api` · **Depends on:** 02, 04 · **Unblocks:** 10, 11, 12, 13
**Estimated work:** ~160k tokens · **Plan:** "Segment 09"

## Why

This is the Todoist replacement's spine: projects, sections, labels, priorities, tasks,
subtasks, recurrence, completion, reminders. Everything the UI shows and the scheduler
fires is created here.

## Your tasks

### 09.1 — projects, sections, labels, views

**Create:** `src/server/waffle/projects.ts`, `labels.ts`, `views.ts`;
`tests/waffle-projects.test.ts`.

- `projects` nest **one level** (`parent_id`); a child cannot have a child. `kind` is
  `"project" | "area"`.
- A section belongs to a project; deleting a project with tasks is refused unless
  `{ cascade: true }` (which archives the tasks, never hard-deletes them).
- Labels are unique by lowercase name; colours are optional and stored as hex.
- Saved views: `{ name, surface: "tasks" | "entries", config }`; the config is validated by
  the pure compiler in segment 10's view model, but stored as opaque JSON here.

### 09.2 — tasks CRUD, ordering, bulk

**Create:** `src/server/waffle/tasks.ts`; `tests/waffle-tasks.test.ts`.

```ts
export function createTask(input: CreateTaskInput): Task;
export function updateTask(id: string, patch: TaskPatch): Task;
export function deleteTask(id: string, opts?: { hard?: boolean }): void;
export function moveTask(id: string, to: { projectId?: string | null; sectionId?: string | null; beforeId?: string | null }): Task;
export function bulkApply(ids: string[], patch: TaskPatch): number;
```

- One-level subtasks; `parent_id` must be a task without a parent.
- `order_key` from `orderKey()` (segment 03); moving between sections rewrites it.
- `due_has_time` + `due_timezone` always travel together.
- Priority 1–4, default 4.
- `uncompletable` tasks ignore complete.
- Bulk: one transaction, one `activity` row, one event.

### 09.3 — completion and recurrence advance

**Modify:** `src/server/waffle/tasks.ts`; `tests/waffle-task-complete.test.ts`.

- Non-recurring: set `completed_at`, write `task_completions`, cancel pending reminders for
  this occurrence.
- Fixed recurring: compute the next occurrence with `nextOccurrence("fixed", after=now)`,
  set `due_at`, write a completion for the **previous** occurrence, cancel that
  occurrence's reminders, keep `completed_count`.
- Completion mode: `nextOccurrence("completion", completedAt=now)`.
- Un-complete: clear `completed_at`, restore the previous `due_at` from the last
  completion row, rearm reminders (segment 11 recomputes; expose a `recompute` hook).
- Idempotent: completing twice in the same second does not advance twice.

### 09.4 — reminders CRUD and automatic reminders

**Create:** `src/server/waffle/reminders.ts`; `tests/waffle-reminders.test.ts`.

- Kinds: `absolute` (trigger_at), `relative` (offset_min), `recurring` (rrule), `location`
  (lat/lng/radius, enabled only on a phone).
- Adding a due **time** to a task creates the automatic reminder at
  `settings.waffle.defaultReminderOffsetMin` — exactly once. Editing the task later must not
  add another; deleting the automatic reminder must not recreate it (a
  `reminders.auto = 0` marker, or an `activity` check — pick one and document it).
- Multiple reminders per task allowed.
- `next_fire_at` is computed by `nextFire()` on every write that could move it.
- Deleting a task deletes its reminders (cascade in code, not only FK).

### 09.5 — routes

**Create** under `app/api/waffle/`: `tasks/route.ts`, `tasks/[id]/route.ts`,
`tasks/[id]/complete/route.ts`, `tasks/[id]/snooze/route.ts`, `tasks/[id]/move/route.ts`,
`tasks/bulk/route.ts`, `projects/route.ts`, `projects/[id]/route.ts`, `sections/route.ts`,
`labels/route.ts`, `views/route.ts`, `views/[id]/route.ts`, `reminders/route.ts`,
`reminders/[id]/route.ts`; `tests/waffle-task-routes.test.ts`.

Every route: `Idempotency-Key` on POST; validation errors are 400 with a message; not found
is 404; one `waffle-changed` per successful mutation.

## Pitfalls

- The linked-entry rule: `tasks.entry_id` is set by capture (segment 05) and never by this
  segment's routes.
- Do not compute recurrence in the route. `tasks.ts` calls `nextOccurrence`.
- `moveTask` must accept `beforeId: null` (move to the end).
- Bulk operations on 500 ids must still be one transaction and one event.
- `task_tags` and `reminders` are not optional details: a task read must include them.
- Tests seed a project, a section and a task through the server functions, not raw SQL,
  so the invariants are exercised.

## Acceptance

- The full lifecycle is drivable with `curl`: create project → section → task with
  recurrence → complete → next occurrence appears → reminder rows exist → bulk reschedule.
- Every mutation fires exactly one `waffle-changed`.
- Full gates green.
