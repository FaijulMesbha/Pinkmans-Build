# Segment 09 — Task API

status: done
commits: 471d691, 3e9a316, 27d6f69, 5ce4b3a, 01da2f4
gates: tsc=0 eslint=0 tests=80/80 (projects+tasks+task-complete+reminders+task-routes)
evidence: node node_modules/tsx/dist/cli.mjs --test tests/waffle-{projects,tasks,task-complete,reminders,task-routes}.test.ts -> 80/80; node node_modules/typescript/bin/tsc --noEmit -> 0; node node_modules/eslint/bin/eslint.js . -> 0

## Tasks

- [x] 09.1 Projects, sections, labels, views
- [x] 09.2 Tasks CRUD, ordering, bulk
- [x] 09.3 Completion + recurrence advance
- [x] 09.4 Reminders CRUD + automatic reminders
- [x] 09.5 Routes

## Notes

**Contracts the later segments consume (names are final).**

`src/server/waffle/tasks.ts`:
- `createTask(input: CreateTaskInput): TaskDetail`, `getTask(id): TaskDetail | null`,
  `listTasks(q: ListTasksQuery) -> { tasks, next }`.
- `updateTask(id, patch: TaskPatch, opts?: WriteOptions)`, `deleteTask(id, { hard?, ...opts })`,
  `moveTask(id, { projectId?, sectionId?, beforeId? }, opts?)`,
  `bulkApply(ids, patch, opts?) -> number`.
- `completeTask(id, { completed?: boolean, ...opts }): TaskDetail` (true/default completes,
  `false` un-completes), `uncompleteTask(id, opts?)`.
- Reminder hooks: `refreshTaskReminders(taskId, now?)` (recompute the `next_fire_at` cache
  with core `nextFire`) and `refreshTaskReminderRules(taskId, now?)` (the same + the R1
  automatic-reminder decision once). Segment 11's boot/`recomputeReminder` and segment 13's
  assessment-created task call the latter; 11 keeps its own `recomputeReminder` name, there
  is no barrel clash.
- `TaskDetail extends Task { labelIds: string[]; reminders: Reminder[] }` — the plan's
  pinned `…: Task` return types are satisfied (a subtype) and a task READ always carries
  its `task_tags` and `reminders` (brief pitfall). Types: `TaskPatch`, `CreateTaskInput`,
  `ListTasksQuery`, `MoveTaskTarget`, `WriteOptions`, `CompleteTaskOptions`.

`src/server/waffle/reminders.ts`: `createReminder` / `updateReminder` / `deleteReminder` /
`getReminder` / `listReminders` / `refreshReminderNextFire(id, now?)` /
`snoozeTaskReminders(taskId, { minutes? | until? }) -> { snoozed, until }`, plus
`ReminderPatch`, `CreateReminderInput`, `SnoozeTaskOptions`, `DEFAULT_LOCATION_RADIUS_M`.

`src/server/waffle/projects.ts`: `createProject` / `updateProject` / `deleteProject(id,
{ cascade? })` / `getProject` / `listProjects`; `createSection` / `updateSection` /
`deleteSection` / `getSection` / `listSections(projectId?)`.
`src/server/waffle/labels.ts`: `createLabel` / `updateLabel` / `deleteLabel` / `getLabel` /
`listLabels`. `src/server/waffle/views.ts`: `createView` / `updateView` (additive
`beforeId` reorder) / `deleteView` / `getView` / `listViews`, `VIEW_SURFACES`.

**Routes (design §13 / brief 09.5).** Every POST requires `Idempotency-Key` (400 without),
scopes the key by `x-lh-device-id`, replays the first result, and 409s on a key reused with
a different payload. Validation errors are 400 with a message, unknown ids 404, and every
successful mutation emits exactly one `waffle-changed` (a replay and a refusal emit none).
- `POST/GET /api/waffle/tasks` — create (body: title + `TaskPatch` fields + `parentId`);
  list (`projectId, sectionId, parentId(+ "null"), labelId, view=today|upcoming|completed,
  completed, includeArchived, q, cursor, limit`).
- `GET/PATCH/DELETE /api/waffle/tasks/[id]` — DELETE is soft by default, `?soft=0` is hard.
- `POST /api/waffle/tasks/[id]/complete` — `{ completed?: boolean }`.
- `POST /api/waffle/tasks/[id]/snooze` — `{ minutes?: number, until?: ISO }` (every enabled
  reminder of the task; default `settings.waffle.snoozeDefaultMin`).
- `POST /api/waffle/tasks/[id]/move` — `{ projectId?, sectionId?, beforeId?: string|null }`.
- `POST /api/waffle/tasks/bulk` — `{ ids: string[], patch: TaskPatch }` → `{ applied }`.
- `GET/POST /api/waffle/projects`, `GET/PATCH/DELETE /api/waffle/projects/[id]`
  (`?cascade=1`).
- `GET/POST /api/waffle/sections`, `GET/PATCH/DELETE /api/waffle/sections/[id]` (the brief
  named only the collection route; design §13 lists the per-id methods and the board needs
  them — additive).
- `GET/POST /api/waffle/labels`, `GET/POST /api/waffle/views`,
  `GET/PATCH/DELETE /api/waffle/views/[id]`.
- `GET/POST /api/waffle/reminders` (`?task=`), `GET/PATCH/DELETE /api/waffle/reminders/[id]`.
- Shared request plumbing (parsers, error→status map) lives in
  `app/api/waffle/tasks/_shared.ts`; Next never routes a non-`route.ts` file.

**Decisions the brief/design left open (no design departure unless listed below).**
1. **Automatic-reminder marker = an `activity` row** (`kind = "task.auto-reminder"`,
   `entity = task`): the brief offered `reminders.auto = 0` or an activity check; the v1
   schema has no `auto` column, so the audit row is the marker. Consequence: a task created
   WITH a due time writes two activity rows (task.created + task.auto-reminder) and R1 is
   exactly-once even after the reminder row is deleted. `waffle-changed` still fires once.
2. `uncompleteTask` deletes the last `task_completions` row (the toggle undoes its own
   completion) and decrements `completed_count`; the previous `due_at` is restored from
   that row before it goes.
3. Completing twice inside one wall-clock second is a no-op even without an idempotency key
   (a retry can never advance a recurring series twice); an already-completed non-recurring
   task is likewise a no-op.
4. `due_has_time`/`due_timezone` travel together: a due time defaults the zone to
   `Asia/Kuala_Lumpur`, an all-day date clears it, `dueHasTime` without `dueAt` is a 400.
   A due instant is normalised through core `parseInstant` and stored as ISO-8601 UTC.
5. Subtasks inherit their parent's project/section; a task that changes project drops a
   section that belongs to the old one. `moveTask` refuses to move a subtask on its own.
6. `deleteTask` soft (default) archives the task and its subtasks and cancels their reminder
   cache; hard removes task + subtasks + `reminders` + `task_completions` + `task_tags` +
   the `search_index` row (cascade in code, as the brief asks).
7. `deleteProject` always archives (never hard-deletes the project); with live tasks it is
   refused unless `cascade`, which archives those tasks and cancels their reminders. Its
   sections are deleted (a section means nothing without its project) and child projects
   archive with the parent.
8. `listTasks` excludes archived rows by default (unlike `listEntries`, where the design
   pins the opposite); `includeArchived=1` shows them. `view=today` = uncompleted due before
   the next local midnight (overdue included), `view=upcoming` = due from then on.
9. Bulk writes re-arm existing reminders but never create an automatic reminder: creating
   500 of them would write 500 activity rows and break the "one transaction, one activity
   row, one event" law. Single-task create/update still run R1.
10. `next_fire_occurrence` holds the occurrence the reminder is for: the task's `dueAt` for
    relative, `triggerAt` for absolute, the computed next instant for recurring, null for
    location. A completed/archived task leaves `next_fire_at` NULL.
11. Location reminders are stored (`radiusM` default 150, lat/lng required) with
    `next_fire_at = NULL` on the host — the phone owns the geofence (design §8.2).
12. Labels are unique by lowercase name (ASCII `lower()`, the parser's vocabulary); the
    stored `name` keeps the caller's casing. Colour must be hex. Saved-view `config` is
    opaque JSON; only `surface ∈ {tasks, entries}` is validated here (segment 10 owns the
    compiler).
13. Idempotency keys are required on the POST routes only, matching segment 05's entries
    routes; PATCH/DELETE carry no key. The task store's writes still accept an optional key
    through `WriteOptions`.

**Known gap to carry forward.** Tasks created by SEGMENT 05's capture path (`createEntry`
inserts the linked task directly) do NOT get the R1 automatic reminder, because 05 merged
before 09 and `src/server/waffle/entries.ts` is not this segment's file. `refreshTaskReminders`
/ `refreshTaskReminderRules` are exported so segment 11's boot recompute (or a later segment
allowed to touch entries.ts) can fill that gap. Segment 13's assessment task must call
`createTask` or `refreshTaskReminderRules` to get exactly one automatic reminder.

**Ownership-matrix gap (conductor-approved, merge=union configured).**
`src/server/index.ts` got FIVE appended lines at EOF (never reordered/edited):
`export * from "./waffle/{projects,labels,views,tasks,reminders}.ts";`. `src/core/index.ts`
was NOT touched: everything the routes need crosses `@/src/server` (types come from
`CreateTaskInput`/`TaskPatch`/… exactly like segment 05's chip type).
Extra files beyond the brief's list, all inside owned paths: `app/api/waffle/tasks/_shared.ts`
(shared HTTP plumbing) and `app/api/waffle/sections/[id]/route.ts` (design §13 methods).

**Test counts.** waffle-projects 14, waffle-tasks 20, waffle-task-complete 11,
waffle-reminders 20, waffle-task-routes 15 = 80 node:test cases (24 suites).

**Carry into report §8:** the route list above; `waffle-changed` once per mutation; the task
read carries labels + reminders; the R1 marker is an activity row.

## Blocked
(nothing)

## Deviations

The label routes are mounted at `/api/waffle/labels` (brief 09.5 names
`labels/route.ts`), while design §13 writes `GET/POST /api/waffle/tags`. The TABLE stays
`tags` (design §7.2) — only the HTTP path follows the brief, so the UI (segment 10) and
anything else must call `/api/waffle/labels`.

<!-- WAVE:DEVIATION
id: 18
decision: The label HTTP routes are /api/waffle/labels (GET/POST) rather than design §13's /api/waffle/tags; the DB table remains `tags`.
reasoning: Segment brief 09.5 lists `labels/route.ts` as the deliverable and the plan's ownership row names labels.ts, so the brief's path is the instructed one; the design's `tags` name only ever described the storage vocabulary.
when: 2026-11-01
-->
