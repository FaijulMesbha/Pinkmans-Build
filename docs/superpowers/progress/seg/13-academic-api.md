# Segment 13 — Academic API

status: done
commits: fb80f66, d9295d3, 47c9b15, 6454747, b051abc
gates: tsc=0 eslint=0 tests=48/48 (academic, academic-link, grade, readings, academic-routes)
evidence: node node_modules/tsx/dist/cli.mjs --test tests/waffle-{academic,academic-link,grade,readings,academic-routes}.test.ts -> 48/48 (14 suites); node node_modules/typescript/bin/tsc --noEmit -> 0; node node_modules/eslint/bin/eslint.js . -> 0; tests/waffle-task-routes.test.ts + tests/waffle-tasks.test.ts -> 35/35 (no regression through the shared barrel)

## Tasks

- [x] 13.1 Terms, courses, class blocks
- [x] 13.2 Assessments, linkage, grade
- [x] 13.3 Readings + lectures
- [x] 13.4 Routes

## Notes

**Store contract — `src/server/waffle/academic.ts`** (names are final for 12/14/15):

- Terms: `createTerm(input)`, `getTerm(id)`, `listTerms()`, `updateTerm(id, patch, opts?)`,
  `deleteTerm(id, { cascade? } & opts)`. `TermPatch`, `CreateTermInput`.
- Courses: `createCourse(input)` (termId REQUIRED, existing term), `getCourse(id)`,
  `listCourses({ termId?, includeArchived? })`, `updateCourse(id, patch, opts?)`,
  `deleteCourse(id, { cascade? } & opts)` — DELETE means ARCHIVE, never a row delete.
  `CreateCourseInput`, `CoursePatch`, `ListCoursesQuery`.
- Blocks: `createBlock(input)` / `getBlock` / `listBlocks({ courseId? })` / `updateBlock` /
  `deleteBlock`; **`courseBlocks(courseId)` is the segment-12 mapping read** — weekday order,
  `[]` for an archived course. `gcalEventId` is writable through create/update/PATCH so 12
  can store the event id; nothing else in the store touches Google.
- Assessments: `createAssessment(input)`, `getAssessment(id)`, `listAssessments({ courseId?,
  status? })`, `updateAssessment(id, patch, opts?)`, `deleteAssessment(id, { cascade? } & opts)`,
  `getAssessmentByTask(taskId)`, `courseGrade(courseId) -> { courseId, grade: GradeResult,
  assessments: Assessment[] }`. `CreateAssessmentInput`, `AssessmentPatch`.
- Readings: `createReading` / `getReading` / `listReadings({ courseId?, status? })` /
  **`courseReadings(courseId)`** (due order, undated last) / `updateReading` / `deleteReading`.
- Lectures: `createLecture` / `getLecture` / `listLectures({ courseId? })` (on_date order) /
  `updateLecture` / `deleteLecture`.
- Every store write accepts `AcademicWriteOptions` (`idempotencyKey?`, `deviceId?`, `now?`); it
  was renamed from `WriteOptions` because segment 09's `tasks.ts` already exports that name and
  both are star-exported from the server barrel (tsc TS2308).

**Core contract — `src/core/waffle/grade.ts`**: `computeGrade(rows) -> GradeResult` and
`GradeRow = Pick<Assessment, "weightPct" | "maxScore" | "score">`. Pure, no clock/IO. The grade
route and segment 14's card must both call it; no grade maths anywhere else. `computeGrade` is
re-exported by `src/core/index.ts` (so `components/` can import it, per the import law).

**Barrel appends (append-only, at EOF; nothing reordered).**
`src/server/index.ts` += `export * from "./waffle/academic.ts";`
`src/core/index.ts` += `export * from "./waffle/grade.ts";`

**Routes — all under `app/api/waffle/academic/`.** GET/POST on the six collections; GET/PATCH/
DELETE on every `[id]`: `terms`, `terms/[id]`, `courses`, `courses/[id]`, `blocks`,
`blocks/[id]`, `assessments`, `assessments/[id]`, `readings`, `readings/[id]`, `lectures`,
`lectures/[id]`, plus `grade/[courseId]` (GET). Shared plumbing is `_shared.ts` (re-exports
segment 09's readers/error map + the academic body builders). Every POST requires
`Idempotency-Key` (400 without), scopes it by `x-lh-device-id`, replays the first result, and
409s on a key reused with a different payload. Validation → 400 with a message, unknown id →
404. Query params: `courses?termId=&includeArchived=1`, `blocks?courseId=`, `assessments?courseId=&status=`,
`readings?courseId=&status=`, `lectures?courseId=`. `grade/:courseId` returns
`{ courseId, grade: GradeResult, assessments }`. Cascade is explicit on `DELETE
courses/[id]?cascade=1`, `DELETE assessments/[id]?cascade=1`, `DELETE terms/[id]?cascade=1`.
`terms/[id]`, `blocks/[id]`, `lectures/[id]` are additive to the brief's route list (CRUD needs
an id; same precedent as segment 09's `sections/[id]`), all inside the owned `academic/**` path.
Every successful mutation emits exactly ONE `waffle-changed` from the store; a replay, a
refusal, a validation error and a read emit none.

**Decisions the brief/design left open (no design departure unless listed under Deviations):**

1. A course REQUIRES a term (`termId` is not nullable through this API even though the column
   is); `code` is unique per term case-insensitively (stored casing kept); `credits` must be a
   finite number > 0; colour must be hex. Blocks: weekday integer 1–7, start/end integer
   minutes 0–1439, start < end; validFrom/validTo are `YYYY-MM-DD`.
2. `deleteCourse` always archives. It is refused while the course owns assessments unless
   `cascade`, and the cascade archives those assessments' LIVE tasks (their reminder cache is
   cancelled), never deletes them. Blocks/readings/lectures keep their rows; an archived
   course's blocks drop out of `listBlocks`/`courseBlocks` (the timetable rule) and it takes no
   new blocks/readings/lectures.
3. `deleteTerm` with courses is refused unless `cascade`, which only DETACHES the courses
   (`term_id = NULL`); it never deletes a course.
4. Assessment `status` vocabulary: `open | submitted | graded | missing` (default `open`).
   Completion flips only `open`↔`submitted`; a manual `graded`/`missing` is never overwritten by
   reconciliation.
5. Linkage: assessment→task writes (create, due/deadline/title edits, cascade delete) happen in
   the SAME transaction as the assessment row. The task→assessment direction (complete/
   un-complete through the task routes, a task-side due/deadline edit, a soft or hard task
   delete) cannot be hooked inside `src/server/waffle/tasks.ts` (segment 09's file, not named
   by this segment), so it is reconciled by `reconcileLinks`: the store subscribes to
   `waffle-changed` (synchronous emit → the pass runs BEFORE the mutating call returns) and
   every academic READ reconciles too. See the WAVE:DEVIATION block. An archived task counts as
   deleted, so archiving a course (cascade) also clears the assessment link and leaves the
   assessment open.
6. The linked task is inserted directly in `academic.ts` with the same row shape `createTask`
   writes (project/section/entry null, priority 4, `<CODE> — <title>`, dueHasTime 1, zone
   `Asia/Kuala_Lumpur`, deadline mirror, `orderKey(null, null)`), because `createTask` starts its
   own transaction and cannot nest inside the assessment's. The R1 automatic reminder is then
   applied EXACTLY ONCE through segment 09's exported `refreshTaskReminderRules` (its activity
   marker prevents a second one on later edits) — brief 13.2's pitfall.
7. Instant fields accept a full ISO value or a local `YYYY-MM-DD` and are stored as ISO-8601
   UTC through core `parseInstant`; `due_at` and `deadline_at` stay in step in both directions,
   and the task title is refreshed on an assessment-title or course-code edit.
8. Deleting an assessment with a linked task is a 400 unless `cascade`; the cascade hard-deletes
   the task (and its subtasks/reminders/completions/labels/search row) plus the assessment.
   Deleting the TASK (soft default or `?soft=0` hard) clears `assessments.task_id` and returns a
   `submitted` assessment to `open`; the assessment row is never destroyed.
9. Reading statuses are `unread | reading | done` (all transitions allowed). `entryId` on a
   reading/lecture must point at a LIVE entry (404 otherwise) and is nulled when the entry is
   archived or hard-deleted. `sessionId`/`sourceId` on a lecture are opaque strings: chats and
   imported sources do not live in `waffle.db`, so this store cannot validate them; the UI
   resolves them. "Linking never copies text": only the id is stored.
10. Grade maths: weights are 0–100; a null/zero weight contributes nothing (not graded and not
    remaining); `score === null` is REMAINING, never 0; a null `maxScore` means the score is
    already a percentage; scores are not clamped (bonus marks count). `earnedPct` is the
    weighted average over graded weight, `projectedPct` carries that average onto the remaining
    weight (null when nothing is graded), and the letter is the 10-point band over `earnedPct`:
    ≥90 A, ≥80 B, ≥70 C, ≥60 D, else F (null when no score). Values are rounded to 2 decimals.
11. Search: academic rows are written to `search_index`/`search_fts` on create/update and removed
    on delete with EXACTLY `rebuildSearchIndex()`'s projection (course: title + code/instructor
    extra; assessment: title + notes + kind extra; reading: title + source/pages body; lecture:
    topic title + on_date extra; the linked task: its own title). Segment 15 can rely on it.
12. Reads reconcile (see 5), so a GET can write a no-op UPDATE; every route exports
    `dynamic = "force-dynamic"`, so nothing is cached.

**Test counts.** waffle-academic 12, waffle-academic-link 15, waffle-grade 7, waffle-readings 9,
waffle-academic-routes 5 = 48 node:test cases (14 suites). The link file's last test is the
segment acceptance: one term, two courses, three weighted assessments, completion flips its
assessment, Today returns the three tasks (the completed one already gone) and the hand-computed
weighted average (86) equals `courseGrade`.

## Blocked

(nothing)

## Deviations

The task→assessment half of design §8.6's "in one transaction" link is reconciled
post-commit (synchronously, through `waffle-changed`, plus on every academic read), because the
task store (`src/server/waffle/tasks.ts`) belongs to segment 09 and is not named by this
segment's task list. Assessment→task writes ARE in the assessment's transaction.

<!-- WAVE:DEVIATION
id: 21
decision: The link from a task write (complete/uncomplete, a task-side due/deadline edit, task deletion) to its assessment is reconciled by academic.ts (a waffle-changed listener plus every academic read) instead of inside the task write's transaction.
reasoning: Design §8.6 requires one owning module and one transaction, but the task write path lives in src/server/waffle/tasks.ts, which segment 13 does not own and may not modify; a transaction cannot nest inside createTask/completeTask anyway. The reconciliation runs synchronously inside the same request before the mutating call returns, so no route or client observes the two rows disagree.
when: 2026-11-01
-->
