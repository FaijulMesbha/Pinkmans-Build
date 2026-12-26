# Segment 14 — Academic UI

status: done
commits: 13c1fa3, 29468d1
gates: tsc=0 eslint=0 tests=32/32 (academic-ui 9, academic-tables 16, waffle-grade 7)
evidence: node node_modules/tsx/dist/cli.mjs --test tests/academic-ui.test.tsx tests/academic-tables.test.tsx tests/waffle-grade.test.ts -> 32/32; node node_modules/typescript/bin/tsc --noEmit -> 0; node node_modules/eslint/bin/eslint.js . -> 0

## Tasks

- [x] 14.1 Courses list + course page
- [x] 14.2 Assessments table, timetable, grade card

## Notes

- Files: `app/academic/page.tsx`, `app/academic/[courseId]/page.tsx`,
  `components/waffle/academic/{course-list,course-page,assessments-table,timetable,grade-card}.tsx`,
  `tests/academic-ui.test.tsx`, `tests/academic-tables.test.tsx`. Modified
  `src/core/waffle/grade.ts` under the owner-authorised exception below (it is already
  re-exported by `src/core/index.ts`, so NO barrel append was needed anywhere).
- `src/core/waffle/grade.ts` gains `neededOnRemaining(assessments, targetPct)`: the
  "what do I need on the remaining weight" calculation design §8.6 asks for. It calls
  `computeGrade` so the card, the table and the grade route cannot disagree. The card
  receives `targetPct` (default `DEFAULT_GRADE_TARGET_PCT = 80`) as an explicit prop; the
  surface computes `neededOnRemaining(...)` and the card only formats.
- `components/settings/study-section.tsx` is left as segment 06's stub, as the owner
  confirmed: it is in segment 14's ownership row but neither task of this segment nor the
  plan names it, so no invented term/grade-display settings UI was added. The
  `StudySection` export name is unchanged.
- Connected surfaces follow the inbox/today pattern: one fetch, `waffle-changed` with a
  250 ms trailing debounce, `useServerResync` on reconnect, `?`-less failure lines that
  keep the last snapshot. Score/status edits PATCH one assessment; the linked task's
  checkbox POSTs `/api/waffle/tasks/:id/complete` (Idempotency-Key) and refetches; the
  refetch reconciles `assessments.status` through segment 13's `reconcileLinks`, and the
  SSE event alone is proven to flip the table too (linkedom test, no reload).
- Responsive: the assessments table is a real table at `md` and stacked rows below it
  (390 px); the timetable scrolls horizontally inside `overflow-x-auto` with a
  `min-w-[640px]` grid; both layouts render the same sorted data.
- UI law: TopBar for both headers (serif title), mono chrome for dates/weights/status,
  course colour only as the 3 px rail (blocks/course rows), gold only as today's 6 px dot
  in the timetable header, no chart library (the grade bar is two divs), no new deps.
- The timetable geometry (`timetablePlacement`, `todayWeekday`) and the table's
  `sortAssessments`/`scorePatch` are pure and pinned in `tests/academic-tables.test.tsx`;
  percentage positions are rounded to 3 decimals so markup is stable.

<!-- WAVE:DEVIATION
id: 26
decision: Segment 14 adds a pure `neededOnRemaining(assessments, targetPct)` to segment 13's `src/core/waffle/grade.ts` under an owner-authorised ownership exception, and the academic grade card takes an explicit `targetPct` prop (default 80%).
reasoning: Design §8.6 and plan 14.2 require the "what do I need on the remaining X% for Y%" calculation, but segment 13 shipped `grade.ts` with `computeGrade` only and neither design nor plan names the target Y; keeping the maths in core (rather than the card) preserves the "a calculation, never a judgment" rule while the explicit defaulted prop keeps the target owner-tunable.
when: 2026-11-01
-->

## Blocked

(nothing)
