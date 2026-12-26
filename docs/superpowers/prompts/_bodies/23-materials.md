---
# SEGMENT 23 — Course material: book/slides upload, link, search, teach

**Prompt id:** `23-materials` · **Depends on:** 13, 22 · **Unblocks:** 24, 25
**Estimated work:** ~140k tokens · **Plan:** the language addendum §L5–L6

## Why

The owner has a 300-page Arabic textbook and Malay slide decks. He needs to upload them
per course, have them searchable, and have the teacher able to read them. The existing
notes import runs full LLM extraction, which is the wrong tool for a whole book: slow,
costly, and it does not index the text.

**Decision (addendum L5):** a material is a file plus deterministically parsed segments.
Upload → parse → store → index → link to a course. Teaching reads the stored text. Graph
extraction stays an explicit per-chapter action, out of scope here.

## Your tasks

### 23.1 — migration 2

**Modify:** `src/server/waffle/migrations.ts` (append; never edit migration 1).

```sql
ALTER TABLE courses ADD COLUMN language TEXT;            -- 'ar' | 'ms' | 'en' | NULL
CREATE TABLE materials (
  id TEXT PRIMARY KEY, course_id TEXT, kind TEXT NOT NULL,   -- book|slides|notes|study_plan
  title TEXT NOT NULL, language TEXT, original_name TEXT, file_path TEXT NOT NULL,
  text_path TEXT, bytes INTEGER, pages INTEGER,
  status TEXT NOT NULL DEFAULT 'uploaded',                   -- uploaded|parsed|failed
  parse_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE material_segments (
  id TEXT PRIMARY KEY, material_id TEXT NOT NULL, ord INTEGER NOT NULL,
  anchor TEXT NOT NULL, label TEXT NOT NULL, page INTEGER, text TEXT NOT NULL
);
CREATE INDEX materials_course ON materials(course_id, created_at);
CREATE INDEX material_segments_material ON material_segments(material_id, ord);
```

Bump `SCHEMA_VERSION` to 2. A test opens a v1 DB and migrates it without data loss.

### 23.2 — the material store

**Create:** `src/server/waffle/materials.ts`, `tests/waffle-materials.test.ts`.

- `createMaterial({ courseId, kind, title, language, filename, bytes })` writes
  `data/materials/<id>/original.<ext>` (streamed or buffered with a 100 MB cap), then
  `status: uploaded`.
- `parseMaterial(id)` calls the existing `parseSource(filePath, bytes)` (do not duplicate
  the parser), writes `segments.json` + `text.md` under the material dir, inserts
  `material_segments`, sets `pages`, `text_path`, `status: parsed`, and re-indexes.
- `deleteMaterial(id)` removes rows, segments, index rows and the directory.
- `listMaterials(courseId)`, `getMaterial(id)`.

Tests: create with a tiny PDF and a tiny PPTX fixture → segments stored, `text.md`
written, `status: parsed`; deleting removes the dir and the index rows; a parse failure
records `failed` + the message and leaves the upload usable.

### 23.3 — Arabic-safe PDF parsing

**Modify:** `src/agent/subagents/source-parse.ts`.

- `pdfLines` currently sorts runs left→right. Detect RTL per line (majority Arabic-block
  characters) and order runs right→left on those lines; keep LTR lines exactly as they are.
- Apply `NFKC` to extracted text so presentation forms become base letters (display too —
  a PDF's presentation forms are not meaningful to keep).
- Flag a page whose text layer looks broken (very few letters, mostly symbols, or a
  reversed-run heuristic) in `scannedPages` (the existing field) so the UI can offer OCR
  with `ara` instead of silently producing nonsense.
- Unit-test the line helper with crafted `PdfTextItem[]` (pure, no PDF file): an LTR line,
  an RTL line, a mixed line.

Do not change the LTR path's behaviour: existing M1 tests must stay green.

### 23.4 — routes and index

**Create:** `app/api/waffle/materials/route.ts` (POST multipart, GET list),
`app/api/waffle/materials/[id]/route.ts` (GET detail, DELETE),
`app/api/waffle/materials/[id]/parse/route.ts` (POST re-parse).
**Modify:** `src/core/waffle/types.ts` (`OwnerType` += `material_segment`),
`src/server/waffle/search-index.ts` (index a segment: title = material title, body =
segment text, extra = `anchor` + `label` + language), `src/server/waffle/search.ts`
(group material hits by material, keep the anchor).

- POST: `courseId`, `kind`, `title`, `language`, `file`; cap 100 MB; 415 on unsupported
  mime (`application/pdf`, PPTX, DOCX, text/markdown, plain text).
- Parse automatically after upload unless `?parse=0`.
- Search results include `materialId`, `materialTitle`, `anchor`, `label` so the UI can
  show "LQAD 2002 · page 42".

Tests: upload a small PDF, parse, `searchKeyword` finds a word from it, delete removes the
hit; a 101 MB upload is rejected; an unsupported mime is 415.

### 23.5 — the course Materials tab

**Create:** `components/waffle/academic/materials-tab.tsx`.
**Modify:** `components/waffle/academic/course-page.tsx` (add the tab),
`components/waffle/search-results.tsx` (material group).

- The tab lists materials (kind icon, pages, language, status), an upload control (file +
  kind + language), a delete with confirm, and a re-parse action on failure.
- Each material has **Teach this** → creates a chat (existing chat API) whose first message
  is a short, fixed instruction: the material's title, course, language, absolute
  `text_path`, and "ask the learner which chapter/page to start with; read the file
  yourself." Then navigates to the chat.
- A course language selector (`ar` / `ms` / `en` / none) on the course header; it sets
  `courses.language` and is inherited by new materials.

Tests: render pins for the tab (rows, status), the upload payload builder, the Teach-this
message text, and the language selector's PATCH.

### 23.6 — grouping and snippets

Search returns at most 3 hits per material, ordered by bm25, with the anchor label; the UI
renders one row per material with "page 42 · 3 matches". Clicking opens the material
detail (a drawer or the course tab) at that anchor — a read-only viewer of the stored
segment text is enough; no PDF viewer.

## Pitfalls

- **Do not** run graph extraction on upload. That is the whole point of L5.
- Do not copy `parseSource`; call it. Keep M1's parser as the single implementation.
- Large files: cap at 100 MB, stream to disk where possible, and never load the parsed text
  into a single DB row for a 300-page book — segments are rows.
- The material dir must live under `data/materials/`, so backup and delete are predictable.
- Idempotent re-parse: delete old segments and index rows in one transaction, then insert.
- Arabic PDF pages that fail must be visible in the UI as "text layer may be broken — OCR
  this page", not silently empty.

## Acceptance

- Upload a real Malay PPTX and a real Arabic PDF; both parse; a search for a word in each
  finds the material with its anchor.
- "Teach this" opens a chat that can read the book and answer about a chapter.
- Deleting a material removes it from search and disk.
- tsc, eslint, and your test files green.
