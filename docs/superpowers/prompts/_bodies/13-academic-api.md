---
# SEGMENT 13 — Academic domain and API

**Prompt id:** `13-academic-api` · **Depends on:** 09 · **Unblocks:** 14, 17
**Estimated work:** ~110k tokens · **Plan:** "Segment 13"

## Why

The owner asked for the full tracker: terms, courses, timetable, assessments with weights,
readings, lectures, grades. The hard part is not the CRUD; it is the **assessment ↔ task
linkage**, which must never produce two rows that disagree or two rows in Today.

## Your tasks

### 13.1 — terms, courses, class blocks

**Create:** `src/server/waffle/academic.ts`, `src/core/waffle/grade.ts`;
`tests/waffle-academic.test.ts`.

- A course belongs to a term; `code` is unique per term; `credits` is a positive number.
- A class block validates weekday 1–7 and `start_min < end_min`, both within 0–1439.
- Archiving a course hides it from lists and the timetable but keeps its tasks.
- `class_blocks` feed segment 12's mapping; expose a `courseBlocks(courseId)` read for it.

### 13.2 — assessments, linkage, grade

**Modify:** `academic.ts`; `tests/waffle-academic-link.test.ts`, `tests/waffle-grade.test.ts`.

Linkage rules (design §8.6), implemented in one module-level helper so no route can diverge:
- creating an assessment with `due_at` creates one task (`due_at`, `deadline_at`,
  title `<CODE> — <title>`, `entry_id` null) and stores `assessments.task_id`;
- editing either due date updates the other **in one transaction**;
- completing the task sets the assessment `submitted`; un-completing sets `open`;
- deleting the assessment deletes the linked task (confirmed at the route level with
  `?cascade=1`, default 400 otherwise);
- deleting the task clears `assessments.task_id` and leaves the assessment `open`;
- `Today`/task lists never render an assessment separately: the task is the row.

`computeGrade(assessments)`:
```ts
export interface GradeResult { earnedPct: number | null; gradedWeightPct: number; remainingWeightPct: number; projectedPct: number | null; letter: string | null }
```
Weighted by `weight_pct`; ungraded assessments count as remaining; `projectedPct` uses the
current average on the remaining weight; no score → `null`, not `0`.

### 13.3 — readings and lectures

- Reading: title, source, pages, due, status (`unread`/`reading`/`done`), optional
  `entry_id`. Linking never copies text; deleting the entry nulls the reference.
- Lecture: date, topic, `session_id` (an existing chat), `source_id` (an imported source),
  `entry_id`. Same nulling rule.
- Reading a course's workload: `courseReadings(courseId)` ordered by due.

### 13.4 — routes

**Create** under `app/api/waffle/academic/`: `terms`, `courses`, `courses/[id]`, `blocks`,
`assessments`, `assessments/[id]`, `readings`, `readings/[id]`, `lectures`,
`grade/[courseId]`; `tests/waffle-academic-routes.test.ts`.

- CRUD + `Idempotency-Key` on POST + one `waffle-changed` per mutation.
- `grade/[courseId]` returns `GradeResult` + the per-assessment rows.
- Cascade delete is explicit (`?cascade=1`), never implicit.

## Pitfalls

- Do not implement grade math in the route or the UI; `src/core/waffle/grade.ts` only.
- Weight maths: percentages are 0–100; a course with no weighted assessments returns nulls.
- The task created for an assessment must not trigger a second automatic reminder path —
  segment 09's automatic reminder applies once, on task creation.
- Deleting a course with assessments: refuse unless `cascade=1`, then archive (not delete)
  the tasks.
- Tests: seed through the server functions, then assert the *task* side as well as the
  assessment side.

## Acceptance

- Create a term, two courses, three assessments with weights; completing a task flips its
  assessment; the table and the grade agree.
- A hand-computed weighted average matches `computeGrade` to 0.01.
- Full gates green.
