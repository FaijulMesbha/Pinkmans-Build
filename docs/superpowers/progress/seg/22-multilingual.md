# Segment 22 — Multilingual text core

status: done
commits: 2d616c4, a636ea3, a077be7, a1d2c58, f65c91f
gates: tsc=0 eslint=0 tests=93/93
evidence: NODE_ENV=test node node_modules/tsx/dist/cli.mjs --test tests/waffle-normalize.test.ts tests/waffle-arabic-search.test.ts tests/waffle-rtl.test.tsx tests/waffle-multilingual-embeddings.test.ts -> 93/93; node node_modules/typescript/bin/tsc --noEmit -> 0; node node_modules/eslint/bin/eslint.js . -> 0. Acceptance: waffle-arabic-search pins the three measured failures (stored "كِتَابٌ" found by "كتاب", "الْقُرْآن" by "القرآن", "ﺍﻟﻜﺘﺎﺏ" by "الكتاب"), the Malay "rumah"/"rumah-rumah" and Bangla round-trips, the reverse symmetry, and that the stored/displayed text keeps its harakat while `search_index` holds the fold; waffle-rtl pins dir="auto" on the drawer/inbox/search/task prose and capture/task inputs, the `<bdi>` around a mixed title's Latin token, the Arabic fallback in --font-ui/--font-prose, and that no source file forces dir="rtl"; waffle-multilingual-embeddings pins eng+ara+msa provisioning (no network, missing pack -> unavailable) and the fake-embedder Arabic/Malay ranking.

## Tasks

- [x] 22.1 `normalizeForSearch` + `detectScript` (pure) + table tests
- [x] 22.2 Wire normalization into index, query and search; rebuild; Arabic/Malay/Bangla round-trips
- [x] 22.3 OCR languages `ara`/`msa` + provisioning + settings key
- [x] 22.4 RTL presentation: `dir="auto"`, Arabic font fallback, `bdi`, render pins
- [x] 22.5 Embedding sanity for Arabic/Malay (fake embedder; real model deferred to the owner)

## Notes
- 22.1 done: `src/core/waffle/normalize.ts` (`normalizeForSearch`, `detectScript`) +
  `tests/waffle-normalize.test.ts` (31-row table, idempotence, Bangla/Malay pinned).
- 22.2 done: the fold is applied on every `search_index` write and by `queryUnits`;
  `search_index` now holds the SEARCH FORM, so `search.ts` reads display title/snippet
  from the source tables (`DISPLAY_COLUMNS`, fold-aware `makeSnippet`). The pre-22 repair
  runs once per open database on the first search (`ensureSearchFormIndex`) — no migration
  file is this segment's to edit (see the deviation block).
- 22.3 done: `ocrLanguages` key + factory/resolver/sanitizer; the worker accepts
  `eng`/`ara`/`msa` and `+` combos (any missing pack → `unavailable`, never a fetch);
  `provision` downloads all three into `data/models/tessdata` (each independent).
- 22.5 done: `queryDisplayText` keeps the meaning path on the words AS TYPED (stored
  passages are display text; only FTS5 gets the fold). Fake-embedder test proves an Arabic
  entry/query is embedded, stored, cached and ranked; the real-model check is a manual note
  in the test header (no model is downloaded by a test).
- 22.4 done: Arabic fallback (`"Noto Naskh Arabic", "Noto Sans Arabic", "Amiri"`) between
  the Latin face and the generic family in all four stacks; `dir="auto"` on drawer/inbox/
  search/task prose + titles, the capture textarea, task title/notes inputs and the OCR/
  transcript folds; `BidiText` (exported from `entry-drawer.tsx`, like `ENTRY_KIND_LABEL`)
  isolates Latin runs in `<bdi>`; code is isolated LTR in globals.css; no `dir="rtl"`
  anywhere (pinned by a source scan over `components/` + `app/`).

- HANDOFF for segment 23: the OCR job the host enqueues still passes
  `lang: OCR_LANG` (`src/server/waffle/ml/jobs.ts`, segment 08's file, outside 22's
  ownership). The worker, the payload contract and provisioning already accept
  `eng`/`ara`/`msa`/`+` combos, so 23 only has to carry the material/attachment language
  into the job payload. `modelPresence().ocr` / `installedModelNames()` still report
  readiness for `eng` alone (also model-files.ts, not 22's), so an absent Arabic pack is
  surfaced by the OCR result's `unavailable`, not by the status route.
- `BidiText` lives in `components/waffle/entry-drawer.tsx` (exported beside
  `ENTRY_KIND_LABEL`, the module's existing shared-helper precedent) because no owned
  module was a better home; `inbox-list`, `search-results`, `task-row` and `task-drawer`
  import it for titles/labels.
- The search form is the projection: a future segment that adds a searchable owner type
  must (a) write through `indexRow` (the fold happens there) and (b) add its display
  columns to `search.ts`'s `DISPLAY_COLUMNS`, or its result rows lose their display title
  and snippet. Segment 23 adds material segments — that is the row to extend.

## Blocked
(nothing)

## Deviation notes for the wave merge
- `ensureSearchFormIndex()` is the pre-22 index repair and runs lazily on the read path
  (`searchKeyword` and `searchAll`), once per open database, instead of from a migration
  step or a one-shot route: `src/server/waffle/migrations.ts` belongs to 23/25 and every
  `app/api/**` route to 15, and this segment owns no startup hook. Behaviour matches the
  brief ("rebuildSearchIndex re-projects every row, once"); only its home moved.
- `tests/settings-waffle.test.ts` (segment 02's file) had to grow by one key: it asserts
  the EXACT factory block and the exact resolved key list, and OWNERSHIP.md's shared-file
  table grants 22 the `waffle.ocrLanguages` append — the assertion cannot stay green
  otherwise. Two lines changed (the factory block + the sorted key list); the test's own
  name already said "plus the later-wave keys". No other segment-02 file was touched.

## Deviations
<!-- WAVE:DEVIATION
id: 29
decision: The pre-22 `search_index` repair (re-project every row through `normalizeForSearch`) runs lazily on the first read (`ensureSearchFormIndex`, once per open database) instead of from a migration step or a one-shot route.
reasoning: The brief allows "a small migration step or a one-shot route", but `src/server/waffle/migrations.ts` is segment 23/25's file, every `app/api/**` route is segment 15's, and `src/instrumentation.ts` is 11/12's — this segment owns no startup hook. The read-path repair is the same one-shot rebuild the brief asks for, self-arming per database handle, and it also fixes a database restored from a pre-22 backup.
when: 2026-11-01
-->

<!-- WAVE:DEVIATION
id: 30
decision: Segment 22 changed two assertions in segment 02's `tests/settings-waffle.test.ts` (the exact `FACTORY_SETTINGS.waffle` block and the exact resolved-key list) to include `waffle.ocrLanguages`.
reasoning: OWNERSHIP.md grants 22 the one-key append to `src/core/settings.ts`, but that file's test asserts the fully concrete block by deepEqual; without the two-key update the appended default makes the merged suite red for a reason unrelated to any other segment. The test is the shape pin for the file this segment is allowed to change, and its own name already reads "plus the later-wave keys". No other file of segment 02 was touched.
when: 2026-11-01
-->
