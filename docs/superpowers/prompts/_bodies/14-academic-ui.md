---
# SEGMENT 14 — Academic UI

**Prompt id:** `14-academic-ui` · **Depends on:** 10, 13 · **Unblocks:** 15
**Estimated work:** ~90k tokens · **Plan:** "Segment 14"

## Why

The academic surfaces are the reason the task engine exists. They must be scannable: what
is due, what is graded, what class is next, and what I need on the final.

## Your tasks

### 14.1 — courses list and course page

**Create:** `app/academic/page.tsx`, `app/academic/[courseId]/page.tsx`,
`components/waffle/academic/course-list.tsx`, `course-page.tsx`;
`tests/academic-ui.test.tsx`.

- List: term selector, course rows (code, title, credits, next deadline, a 3 px course
  colour rail), an "add course" affordance (a small inline form, no modal stack).
- Course page: header (code, title, instructor, term), then tabs
  `Assignments · Readings · Schedule · Lectures · Grade`.
- Empty states are one quiet line each.

### 14.2 — assessments table, timetable, grade card

**Create:** `components/waffle/academic/assessments-table.tsx`, `timetable.tsx`,
`grade-card.tsx`; `tests/academic-tables.test.tsx`.

- Assessments table: sorted by due, columns weight / score / status, inline edit of score
  and status, a row click opens the linked task's drawer.
- Timetable: a 7 × 12 grid (07:00–19:00) with blocks positioned by minutes; today's column
  marked with the gold dot; blocks are read-only and open the course.
- Grade card: current %, graded weight, remaining weight, "you need X% on the rest for Y%"
  computed by the pure function (segment 13), never in the component.
- Responsive: at 390 px the table becomes stacked rows, the grid scrolls horizontally.

## Pitfalls

- No chart library. The grade card is text and a thin bar.
- Use the existing `TopBar` for the page header (serif title), not a bespoke header.
- The course colour is a 3 px rail/dot, not a filled card.
- All maths comes from `src/core/waffle/grade.ts`; the component only formats.
- Tests: `renderToStaticMarkup` pins for the table and the grade card; timetable geometry
  tested as a pure function (minutes → grid row/column).

## Acceptance

- A term with two courses, three assessments and a timetable renders correctly at 390 px
  and 1280 px.
- Completing a linked task from the table flips the status without a reload (event refetch).
- Full gates green.
