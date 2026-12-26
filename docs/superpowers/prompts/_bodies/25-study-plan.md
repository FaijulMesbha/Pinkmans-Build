---
# SEGMENT 25 — Study-plan import

**Prompt id:** `25-study-plan` · **Depends on:** 13, 23 · **Unblocks:** —
**Estimated work:** ~90k tokens · **Plan:** the language addendum §L8

## Why

Every course usually hands out a study plan or syllabus: week-by-week topics, assessment
names, dates and weights. Typing that in is exactly the logistics the harness exists to
absorb. The owner wants to upload it per course, review what the app understood, and have
the assessments, readings and tasks appear.

**Decision:** parse the document deterministically, show an **editable preview**, and
create records only after the owner confirms. No silent writes, no AI-only extraction in
this segment.

## Your tasks

### 25.1 — pure extraction

**Create:** `src/core/waffle/study-plan.ts`, `tests/waffle-study-plan.test.ts`.

```ts
export interface PlanItem {
  kind: "assessment" | "reading" | "task";
  title: string;
  dueAt: string | null;          // ISO UTC, all-day = local 00:00
  week: number | null;
  weightPct: number | null;
  maxScore: number | null;
  assessmentKind: "assignment" | "quiz" | "exam" | "project" | "lab" | "presentation" | null;
  sourceAnchor: string;          // the segment anchor it came from
  confidence: "high" | "low";
}
export function extractPlan(segments: { anchor: string; label: string; text: string }[], opts: { now: Date; timeZone: string }): PlanItem[];
```

Rules:
- Recognise assessment words (`assignment`, `quiz`, `test`, `exam`, `midterm`, `final`,
  `project`, `presentation`, `lab`, `tutorial`) and Malay equivalents (`tugasan`, `kuiz`,
  `ujian`, `peperiksaan`, `projek`, `pembentangan`, `amali`) plus Arabic (`واجب`, `اختبار`,
  `امتحان`, `مشروع`).
- Dates: `DD/MM`, `D Month YYYY`, `Month D`, `Week N` (resolved against the course term's
  start date if available, else `now`), Arabic-Indic digits through segment 22's
  normalizer; month names in English and Malay (`Januari`…`Disember`).
- Weights: `20%`, `20 %`, `weight: 20`, `(20 marks)`.
- A line with a date but no assessment word is a `task`; a line starting with a reading
  verb (`Read`, `Baca`) or containing page ranges is a `reading`.
- Never invent a date or a weight: `null` and `confidence: "low"` instead.
- Deterministic: same segments + same clock → same items.

Tests: a table of ~20 lines across English, Malay and Arabic, including a line with two
dates, a percentage in a separate column, and a week-only line. Bangla/Chinese text that
looks like a plan must not crash.

### 25.2 — storage

**Modify:** `src/server/waffle/migrations.ts` (migration 3):

```sql
CREATE TABLE study_plan_items (
  id TEXT PRIMARY KEY, material_id TEXT NOT NULL, kind TEXT NOT NULL,
  title TEXT NOT NULL, due_at TEXT, week INTEGER, weight_pct REAL, max_score REAL,
  assessment_kind TEXT, source_anchor TEXT, confidence TEXT NOT NULL,
  created_entity_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX study_plan_items_material ON study_plan_items(material_id);
```

Bump `SCHEMA_VERSION` to 3. The uploaded plan is a `materials` row with `kind = 'study_plan'`
(segment 23's table); its segments feed the extractor.

### 25.3 — routes

**Create:** `app/api/waffle/academic/study-plan/route.ts` (POST upload + extract preview;
GET list by course), `app/api/waffle/academic/study-plan/[id]/route.ts` (GET preview as
editable items; PATCH one item; DELETE the upload),
`app/api/waffle/academic/study-plan/[id]/confirm/route.ts` (POST confirm).

- POST: multipart (`courseId`, `file`), cap 100 MB, parse via segment 23's material store,
  extract, persist the items **unconfirmed**, return them. No assessments yet.
- PATCH: edit title/date/weight/kind before confirming (the preview is the contract).
- Confirm: for each selected item, create the entity through segment 13's APIs:
  `assessment` (with `weight_pct`, `max_score`, due date), `reading`, or `task`. Write
  `created_entity_id`; a second confirm of the same item must **not** duplicate (skip if
  `created_entity_id` is set). One transaction per item, one `waffle-changed` per batch.
- Idempotency-Key on POST and confirm.

Tests: upload a fixture syllabus → items; edit one; confirm → the assessments exist and the
grades table shows them; confirm again → no duplicates; delete the upload → items and
created entities stay (the plan is a source, not an owner) or are removed with a flag —
pick one and document it.

### 25.4 — the UI

**Modify:** `components/waffle/academic/materials-tab.tsx` (a "Study plan" upload action)
and `components/waffle/academic/course-page.tsx`; **create**
`components/waffle/academic/study-plan-panel.tsx`.

- Upload → a preview table: checkbox, kind, title, date, weight, confidence, source anchor.
  Low-confidence rows are visually quiet-marked (mono `?`), not red.
- Inline edit of title/date/weight/kind; "Confirm selected" → creates; a result line says
  how many were created.
- The panel sits in the Materials tab, below the material list; no new top-level tab.
- Copy tone: "here is what I read — fix anything wrong, then confirm", not "import".

Tests: render pins for the preview rows and the confidence marker; the confirm payload
builder sends only selected ids.

## Pitfalls

- **Never create assessments on upload.** Preview first, confirm second.
- Do not call a model. If the rule-based extraction misses something, the owner edits it in
  the preview; AI structuring is a later segment.
- Dates are local; store UTC all-day at local 00:00 via `Intl` parts (the repo's law).
- Weight parsing must not treat a year (`2026`) or a page number as a percentage.
- Re-confirm is the failure mode that matters: test it explicitly.
- The plan's text may be Arabic or Malay; use segment 22's normalizer for digits, not a
  second implementation.

## Acceptance

- A real syllabus upload produces a sensible preview, the owner edits one row, confirms,
  and the assessments appear in the course with the right dates and weights.
- Confirming twice creates nothing twice.
- tsc, eslint, and your test files green.
