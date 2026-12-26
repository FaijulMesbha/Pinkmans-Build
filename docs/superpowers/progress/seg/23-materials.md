# Segment 23 — Course material

status: done
commits: 299245b, a1f5992, c2b688d, 0bc3179, 896b53b, 36dc842, 5b476f1
gates: tsc=0 eslint=0 tests=53/53
evidence: NODE_ENV=test node node_modules/tsx/dist/cli.mjs --test tests/waffle-materials.test.ts tests/waffle-materials-migration.test.ts tests/waffle-materials-routes.test.ts tests/waffle-materials-ui.test.ts tests/waffle-source-rtl.test.ts -> 53/53 (19 suites); with tests/source-parse.test.ts (M1 regression) -> 64/64; node node_modules/typescript/bin/tsc --noEmit -> 0; node node_modules/eslint/bin/eslint.js . -> 0

## Tasks

- [x] 23.1 Migration 2: materials, material_segments, courses.language
- [x] 23.2 Material store: upload, parse, segment, index, delete
- [x] 23.3 Arabic-safe PDF line reconstruction + NFKC + broken-page flags
- [x] 23.4 Routes + `material_segment` owner type + search grouping
- [x] 23.5 Materials tab, upload, Teach-this action, course language selector
- [x] 23.6 Grouped search results with anchors

## Notes

**What shipped, in one paragraph.** A course material is a file plus deterministic
segments (addendum L5), never a graph extraction. `materials` + `material_segments`
(migration 2) and `courses.language` are the schema; `src/server/waffle/materials.ts`
is the whole store; `app/api/waffle/materials/**` is the wire;
`components/waffle/academic/materials-tab.tsx` is the course shelf;
`search-index.ts`/`search.ts` make every segment findable and fold them back to one
hit per material.

**Contracts later waves must use (names are final).**
- `src/server/waffle/materials.ts`: `MATERIAL_MAX_BYTES` (100 MB),
  `MATERIAL_MIME_EXTENSIONS`, `MATERIAL_KINDS`, `MATERIAL_LANGUAGES`,
  `MaterialSizeError` (413), `MaterialTypeError` (415), `materialsRoot()`,
  `materialDir(id)`, `resolveMaterialExtension(filename, mime)`,
  `createMaterial(input, opts)` → `Material`, `parseMaterial(id, opts)` →
  `Promise<{ material, error }>` (a failed parse RESOLVES with `status: "failed"`),
  `deleteMaterial`, `getMaterial`, `listMaterials(courseId?)`,
  `listMaterialSegments(id)`, `BROKEN_TEXT_LAYER_FLAG`.
- Core record shapes (in `src/core/waffle/types.ts`, exported through the core barrel):
  `Material`, `MaterialKind`, `MaterialLanguage`, `MaterialStatus`, `MaterialSegment`,
  `MaterialSearchHit`, and `IndexOwnerType = OwnerType | "material_segment"` (see
  deviation 31). `Course.language?: MaterialLanguage | null` is OPTIONAL on purpose so
  pre-23 fixtures keep type-checking; `toCourse` always fills it.
- Index rows: `owner_type = 'material_segment'`, `owner_id = <segment id>`, title =
  material title, body = segment text, extra = `anchor label language`.
  `search-index.ts` exports `indexMaterialSegment`, `materialSegmentIndexRow`,
  `materialSegmentRows`.
- Search: `searchAll` returns `MaterialSearchResults` (`SearchResults` + `materials:
  MaterialSearchHit[]`); `groupSearchResults` adds `materials`. One hit per material,
  at most 3 segment hits, best-bm25 anchor + label + `matchCount` (≤ 3), sorted by
  score. Material rows never appear in `results` (they are not drawer owners).
- Routes: `POST /api/waffle/materials` (multipart: `courseId, kind, title, language?,
  file`; auto-parse unless `?parse=0`), `GET /api/waffle/materials?courseId=`,
  `GET|DELETE /api/waffle/materials/:id` (detail returns `{...material, segments}`),
  `POST /api/waffle/materials/:id/parse`, `PATCH /api/waffle/materials/course-language`
  (`{courseId, language}` → the updated course; see deviation 32).
- `components/waffle/academic/materials-tab.tsx` exports `MaterialsTab` (connected),
  `MaterialsPanel` (presentational), `MaterialViewer`, `CourseLanguageSelect`, and the
  tested pure seams `buildMaterialUploadForm`, `teachThisMessage`, `teachThisChatUrl`,
  `setCourseLanguage`. `materialLocation` (the "page 42 · 3 matches" text) lives in
  `search-results.tsx`. `course-page.tsx` gained `AcademicTabId` `"materials"`
  (appended AFTER the design §8.6 five), the `materials` panel prop and the
  `onLanguageChange` header hook.

**Storage.** `data/materials/<id>/original.<ext>`, `text.md`, `segments.json` — all
derived from the generated row id, never from a request. `file_path`/`text_path` are
ABSOLUTE because Teach-this hands `text_path` to the teacher; a moved `LH_DATA_DIR`
needs a re-parse. The 100 MB cap is enforced by the route (content-length fast path +
`file.size`), the store (`bytes.byteLength`), and again when reading for a parse.

**For segment 24 (teaching).** `teachThisMessage` is the fixed first message:
```
Teach me from "<title>".
Course: <CODE> — <title>
Language: Arabic | Bahasa Melayu | English
Text file: <absolute text_path>
Ask the learner which chapter/page to start with; read the file yourself and teach from it.
```
The action creates a real chat (`POST /api/chats`) and navigates to
`/chat/<id>?prompt=…` (the composer's first-send path). Segment 24 can add the chat
`language` in that same create call; `course.language` is on the course header and a
new material inherits it in `createMaterial`.

**For segment 25 (study plan).** `materials.kind` already includes `study_plan`;
`parseMaterial` parses it with the same `parseSource` (PDF/PPTX/DOCX/MD/TXT), and
`listMaterialSegments` is the parsed text in `ord` order. Migration 3 appends after
migration 2 — never edit migration 2.

**Reviewed behaviours worth knowing.**
- A failed parse KEEPS the upload: status `failed`, `parse_error` set, original file
  untouched, `text_path` NULL, no segments; "Parse again" reuses the file.
- A re-parse deletes the old segment rows AND their index rows inside the same write
  transaction, then inserts new ids (pinned by `waffle-materials.test.ts`).
- A page the parser reported in `scannedPages` gets
  ` · text layer may be broken — OCR this page` appended to its segment label in the
  DB, so the viewer shows it (the parser's own labels are untouched — M1's test).
- `groupMaterialHits` fetches up to 150 keyword rows so a book cannot starve the list;
  `matchCount` counts the (≤ 3) returned hits, which is what the UI's "page 42 · 3
  matches" means.
- The upload control also carries an optional TITLE field (blank → the file name
  without its extension); the brief listed file + kind + language, but the API needs a
  title and silently using a filename as the material title is worse.
- `src/core/index.ts` and `src/server/index.ts` were APPENDED to (the documented
  merge=union barrel convention every segment follows); no existing line was changed.

**Not demonstrated here (manual).** The acceptance's "real Malay PPTX and real Arabic
PDF": no real course files exist in the repo and none may be downloaded, so the suite
builds a PDF/PPTX in code (pdf-lib/JSZip) and pins the Arabic logic with crafted
`PdfTextItem[]` (`waffle-source-rtl.test.ts`: LTR unchanged, RTL run order, mixed line,
NFKC presentation forms, broken-page flag). The owner's real files still need one manual
upload + search + Teach-this pass on the host.

**Gates.** My five test files: 53/53. M1's `tests/source-parse.test.ts` still 11/11 with
the parser change. The full suite was deliberately not run (the wave merge owns it).

## Blocked

(nothing)

## Deviations

<!-- WAVE:DEVIATION
id: 31
decision: Material segments are indexed under a new `IndexOwnerType = OwnerType | "material_segment"` and returned as their own `MaterialSearchHit[]` group, leaving `OwnerType` at the six design owners.
reasoning: OWNERSHIP.md gives segment 23 no file that consumes `OwnerType` exhaustively, but segment 15's `components/waffle/command-palette.tsx` typechecks `Record<WaffleSearchHit["ownerType"], string>`; adding `material_segment` to `OwnerType` (as brief 23.4 says) fails `tsc --noEmit` in that file, which this segment may not edit. The search-index vocabulary and the material result shape still carry `material_segment` exactly as briefed; only the shared `OwnerType` alias stayed frozen. Widening `OwnerType` later is a one-line change in `types.ts` plus one palette map entry.
when: 2026-11-01
-->

<!-- WAVE:DEVIATION
id: 32
decision: The course-header language selector writes `courses.language` through `PATCH /api/waffle/materials/course-language`, composing the academic store's `updateCourse`, instead of the academic course PATCH route.
reasoning: OWNERSHIP.md grants segment 23 `src/server/waffle/academic.ts` but NOT `app/api/waffle/academic/_shared.ts`, and segment 13's `coursePatchFrom` drops an unknown `language` key, so the existing PATCH could never persist it. A materials-owned endpoint (inside 23's `app/api/waffle/materials/**`) keeps every edit in this segment's paths while the store call, validation, `activity` row and `waffle-changed` emission stay the academic ones. The UI helper is `setCourseLanguage` in `materials-tab.tsx`; a future wave can move the field into `coursePatchFrom` and delete the endpoint without touching the store.
when: 2026-11-01
-->

<!-- WAVE:DEVIATION
id: 33
decision: Segment 23 appended `language` to the `courses` column pin in segment 02's `tests/waffle-schema.test.ts`.
reasoning: Brief 23.1 adds `courses.language` in migration 2, but that test deep-equals the exact `PRAGMA table_info(courses)` list for the migrated database, so the merged suite goes red for a reason unrelated to any other segment. The file is segment 02's and is not named in this segment's tasks; the edit is one expected-column entry, the same narrow exception as deviation #30, and no other file of segment 02 was touched.
when: 2026-11-01
-->
