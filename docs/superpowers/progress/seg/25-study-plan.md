# Segment 25 — Study-plan import

status: done
commits: d5afc7b, 3873e2f, 35d1f22, 1462cac, 7c2c753
gates: tsc=0 eslint=0 tests=46/46
evidence: NODE_ENV=test node node_modules/tsx/dist/cli.mjs --test tests/waffle-study-plan.test.ts tests/waffle-study-plan-store.test.ts tests/waffle-study-plan-routes.test.ts tests/waffle-study-plan-ui.test.ts tests/waffle-materials-migration.test.ts -> 46/46 (15 suites); node node_modules/typescript/bin/tsc --noEmit -> 0; node node_modules/eslint/bin/eslint.js . -> 0

## Tasks

- [x] 25.1 Pure `extractPlan` (English/Malay/Arabic lines, dates, weights)
- [x] 25.2 Migration 3: study_plan_items
- [x] 25.3 Routes: upload+preview, edit, confirm (idempotent)
- [x] 25.4 Preview panel + inline edit + confirm

## Notes

**What shipped.** `src/core/waffle/study-plan.ts` is the pure rule-based extractor
(`extractPlan`, `PlanItem`, `PlanSegment`, `PLAN_ITEM_KINDS`, `PLAN_ASSESSMENT_KINDS`).
`src/server/waffle/study-plan.ts` is the whole store. Migration 3 adds `study_plan_items`
(and `SCHEMA_VERSION` is now 3). The wire is `app/api/waffle/academic/study-plan/**`;
the UI is `components/waffle/academic/study-plan-panel.tsx`, hosted by the Materials tab
below the material shelf.

**Extraction rules (pinned by `tests/waffle-study-plan.test.ts`).**
- Order per line: assessment word → reading verb/page reference → a line with a date or
  `Week N` → otherwise no row. English/Malay/Arabic assessment words map to
  `assignment|quiz|exam|project|lab|presentation`; `tutorial` is an assessment word with
  `assessmentKind: null` (the union has no tutorial member).
- Two dates on a line: the date after a due/deadline/by/before/tarikh/akhir/sebelum marker
  wins; with no marker the LATEST date wins. One date is the due date.
- `Week N` = the reference date + (N−1) weeks, local 00:00. The reference is the course
  term's `startDate` when the term has one, else the clock — the store computes it
  (`studyPlanReferenceDate`); `extractPlan`'s `now` is that reference. A yearless date takes
  the reference year.
- Weights: `20%`, `20 %`, `weight: 20`, `(20 marks)`/`20 markah` (the marks form fills
  `maxScore`, not `weightPct`). A year or a page number is never a weight.
- Arabic-Indic/Persian digits go through segment 22's `normalizeForSearch`; titles are
  sliced from the ORIGINAL text (display law), so Arabic prose keeps its harakat.
- `confidence: "high"` only when a date resolved AND (the row is not an assessment OR it
  carries a weight/maxScore). Everything else is `"low"` — the preview's mono `?`.

**Store/route contracts.**
- `createStudyPlan(input, opts)` (async) → `{ plan, items }`, uploads a `materials` row with
  `kind = 'study_plan'`, parses it with segment 23's parser, extracts and persists the rows
  UNCONFIRMED. A repeated `Idempotency-Key` returns the first plan/preview.
- `listStudyPlans(courseId?)` → `StudyPlanSummary[]` (`Material` + `itemCount`, `createdCount`).
- `getStudyPlan(id)` → `{ plan, items } | null`; `listStudyPlanItems(materialId)`.
- `updateStudyPlanItem(planId, itemId, patch, opts)` — title/kind/dueAt/week/weightPct/
  maxScore/assessmentKind/confidence; a local `YYYY-MM-DD` is stored as local-midnight UTC.
- `confirmStudyPlan(planId, itemIds, {deviceId?, now?})` → `{ created, skipped, items }`;
  creates through `createAssessment` / `createReading` / `createTask`, stamps
  `created_entity_id`, and skips a stamped row (confirming twice creates nothing twice).
- `deleteStudyPlan(id)`.
- Routes: `POST/GET /api/waffle/academic/study-plan` (multipart `courseId`, `file`,
  optional `title`; 100 MB; 201 preview), `GET|PATCH|DELETE /:id`, `POST /:id/confirm`.
  PATCH's body names the row: `{ itemId, title?, dueAt?, week?, weightPct?, maxScore?,
  kind?, assessmentKind?, confidence? }` (the upload id stays in the path because DELETE
  owns it). POST/confirm require `Idempotency-Key`; DELETE and PATCH accept one.
- UI exports: `StudyPlanPanel` (connected), `StudyPlanPreview` (presentational),
  `buildConfirmPayload`, `confirmResultLine`, `buildStudyPlanUploadForm`, `planDateLabel`,
  `confidenceMarker`. `MaterialsTab` gained the `studyPlan?: ReactNode` slot, which renders
  below the material list; `CourseSurface` composes `<StudyPlanPanel>` into it.

**Decisions the brief left open.**
- DELETE removes the upload, its segments and its unconfirmed preview rows; the
  assessments/readings/tasks already created STAY ("the plan is a source, not an owner").
- A confirmed preview row is frozen (`updateStudyPlanItem` 400s); the created record is the
  truth. Re-confirm is idempotent through `created_entity_id`, not through replaying the
  HTTP key — the brief's stated contract.
- `created_entity_id` is stamped in a tiny second write immediately after each entity: the
  academic/task stores own their own transactions and cannot be called inside an outer one,
  so "one transaction per item" is the dependency's transaction; a deterministic per-item
  Idempotency-Key (`study-plan-item:<id>`) covers the crash window.
- The preview panel lives in `course-page.tsx` (composed into the `MaterialsTab` slot); the
  "Study plan" upload action is the panel's own submit button, inside the Materials tab.
- Marks/weight: `(20 marks)` fills `maxScore`; a percentage or `weight: N` fills `weightPct`.

**Manual acceptance not demonstrated here.** No real course syllabus exists in the repo and
none may be downloaded, so the route test uploads a markdown fixture through the same
`parseMaterial` path a PDF/PPTX/DOCX would take. The owner's real file still needs one
upload → edit one row → confirm pass on the host; the PDF path differs only in segment 23's
parser, which is already pinned.

**Gates.** My four test files + segment 23's migration test: 46/46. Full `tsc` and `eslint .`
are green. The full suite was deliberately not run (the wave merge owns it).

## Blocked

(nothing)

## Deviations

Two, both recorded below: segment 23's migration test pinned the old schema version (the
same narrow cross-segment exception as deviation #33), and the confirm batch cannot be
exactly ONE `waffle-changed` because each created entity emits from segment 13/09's store.

<!-- WAVE:DEVIATION
id: 36
decision: Segment 25 updated two version assertions in segment 23's tests/waffle-materials-migration.test.ts ([1, 2] -> [1, 2, 3], SCHEMA_VERSION 2 -> 3, schema_migrations count 2 -> 3).
reasoning: Brief 25.2 appends migration 3 and bumps SCHEMA_VERSION to 3, but that test says "opens a v1 database, migrates it" and pins the exact applied-version list and SCHEMA_VERSION, so the merged suite would go red for a reason unrelated to any other segment. OWNERSHIP.md names migrations.ts as appended by 25 but not this test; the edit is three expected values, the same narrow exception as deviations #30/#33, and no other file of segment 23 was touched.
when: 2026-11-01
-->

<!-- WAVE:DEVIATION
id: 37
decision: A confirm batch emits one `waffle-changed` from the study-plan store at the end, but each created entity also emits its own from the academic/task store, so a batch of N rows produces N+1 events instead of exactly one.
reasoning: Brief 25.3 asks for "one waffle-changed per batch", while also requiring every entity to be created through segment 13/09's APIs. Those stores emit inside their own write transactions (their contract), and this segment may not modify them or suppress their events. The batch event still exists, the payload-free event is idempotent, and the UI refetches on any of them (CourseSurface debounces 250 ms), so the notify-then-fetch contract holds; only the exact count differs.
when: 2026-11-01
-->
