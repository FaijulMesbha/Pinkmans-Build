# Segment 15 — Search

status: done
commits: 28544e6, fe7b56d, 6ba220c
gates: tsc=0 eslint=0 tests=62/62 (waffle-search, waffle-search-merge, search-ui, waffle-keyboard)
evidence: NODE_ENV=test node node_modules/tsx/dist/cli.mjs --test tests/waffle-search.test.ts tests/waffle-search-merge.test.ts tests/search-ui.test.ts tests/waffle-keyboard.test.ts -> 62/62; node node_modules/typescript/bin/tsc --noEmit -> 0; node node_modules/eslint/bin/eslint.js . -> 0. Acceptance: a Bangla transcript ("শান্ত") is found by keyword search; a controlled memory vector is found by a description with no keyword overlap in meaning and merged modes.

## Tasks

- [x] 15.1 Keyword + operators
- [x] 15.2 Merged ranking + API
- [x] 15.3 Search UI

## Notes

**Contracts the later segments consume (names are final).**

`src/core/waffle/query.ts`: `parseQuery(q, now = new Date())` → `{ text, filters: { kind?, tag?, project?, dueBefore?, dueAfter? } }`,
`queryUnits(text)` → `{ term, phrase }[]`, `queryPlainText(text)`, `isShortQuery(text)`, `QUERY_TIME_ZONE = "Asia/Kuala_Lumpur"`.
Operators: `kind:`, `tag:`, `project:`, `due:<7d` / `due:>YYYY-MM-DD` / `due:<YYYY-MM-DD`, `before:`, `after:`, quoted
phrases. Unknown or malformed `key:value` stays text. Date-only bounds resolve to LOCAL midnight (+08); `>`/`after`
to the NEXT local midnight; `due:<7d` to `now + 7 days` exactly.

`src/core/waffle/fusion.ts`: `SearchMode = "keyword"|"meaning"|"merged"`, `WaffleSearchHit` (segment 03's `SearchHit`
plus `id`, `dueAt?`, `courseId?`), `SearchResults { results, mode, semanticAvailable }`, `reciprocalRankFusion(lists,
{ k, recency, recencyBoost })`, `recencyWeight(at, now)`, `RRF_K = 60`, `RECENCY_BOOST = 0.005` (linear decay over 30
days). The bare `SearchHit` name stays excluded from the core barrel (`./search.ts` owns it) — use `WaffleSearchHit`.

`src/server/waffle/search.ts`: `searchAll(q, mode, { limit?, now? })` (default limit 20, max 100; each list capped at
50 before fusion), `groupSearchResults(results)` → `{ mode, semanticAvailable, tasks, entries, academic }`, and
`makeSnippet(source, needles)`. Scores are "higher is better" in every mode: keyword = `-bm25`, meaning = cosine,
merged = RRF. Keyword rows are ordered title-hit-first, then bm25. Semantic uses segment 08's `searchSemantic` and its
vector cache; a missing model returns [] and `semanticAvailable: false`.

**Route:** `GET /api/waffle/search?q&mode&limit` → 200 `{ mode, semanticAvailable, tasks, entries, academic }`; every
row has a stable `id` = `ownerType:ownerId`. Unknown mode / limit outside 1–100 → 400; empty `q` → 200 with empty
groups. `app/api/waffle/search/route.ts` is thin; all SQL is in the store.

**Filter semantics (decided here, ambiguous in the design):** filters restrict the candidate owner types and are
ANDed: `kind:` → entries only, `project:`/`due:` → tasks only, `tag:` → entries + tasks (dotted across `entry_tags`
and `task_tags`). `kind:note project:Work` therefore honestly returns nothing. Filter values match an id OR a name,
case-insensitively. Academic due dates are display-only in the results (`dueAt`), not filter targets.

**UI (components, never mounted by this segment):**
`components/waffle/search-results.tsx` — `SearchResults` (grouped Tasks/Entries/Academic; HTML-free snippets
highlighted client-side; empty state "nothing yet — try fewer words"; an honest line when meaning is off),
`searchTarget`, `groupedHits`, `flattenSearchResponse`, `highlightParts`, `SearchResultDrawer` (fetches the owner and
mounts the existing EntryDrawer/TaskDrawer). Academic rows navigate: a course to `/academic/<id>`, an
assessment/reading/lecture to `/academic/<courseId>` (segment 14's page shape).
`components/waffle/search-bar.tsx` — `SearchBar` (150 ms debounce, abort-on-keystroke, previous results stay visible,
never blocks typing), `SearchBarView` (SSR pin), `SEARCH_DEBOUNCE_MS = 150`, `searchRequestUrl`, `fetchSearchResults`,
`nextSearchMode`. The two-side Keyword/Meaning toggle rests at merged; pressing the forced side again releases it to
merged (the design wants a two-button toggle whose default is merged).
`components/waffle/command-palette.tsx` — modified (segment 10's file, allowed): new `search` group ("Results") FIRST;
`PALETTE_SEARCH_DEBOUNCE_MS = 150`, `PALETTE_SEARCH_LIMIT = 5`, `paletteSearchCommands`, `paletteSearchHits`;
`CommandPalette` gained optional `search`/`onOpenSearchHit`; `CommandPaletteHost` defaults to one merged
`/api/waffle/search` call and opens the same `SearchResultDrawer` (entries/tasks) or routes to the academic page.
The ⌘K decision is untouched: the palette is still UNBOUND on `lh:kbd-command-palette`, and `paletteCommands` is
unchanged. `tests/waffle-keyboard.test.ts` re-run green (18/18).

**Barrels appended (never reordered):** `src/core/index.ts` → `./waffle/query.ts`, `./waffle/fusion.ts`;
`src/server/index.ts` → `./waffle/search.ts` (which re-exports `SearchMode`/`SearchResults`/`WaffleSearchHit` so app
routes can take them from the one server barrel).

**Known limitation in another segment's file (not edited):** segment 05's `rebuildSearchIndex()` re-derives
`search_index` from the six source tables and does NOT project media OCR/transcript text into `extra` (only segment
07's live `reindexMediaOwner`, on OCR/transcript write, does). The Bangla/OCR acceptance passes on the live path, but a
manual/startup `rebuildSearchIndex()` would drop transcript search until the media is re-OCR'd/re-transcribed. Segment
05 owns that file, so this is recorded rather than fixed.

**Not mounted:** segment 15 owns no page (segment 06 owns `app/memory/page.tsx`), so `<SearchBar />` is exported ready
to mount but the live entry point today is the command palette on Today. See the deviation below.

## Blocked
(nothing)

## Deviations

<!-- WAVE:DEVIATION
id: 27
decision: The search bar/results ship as exported components but are not mounted on a page; the command palette on Today is the live search entry point this wave.
reasoning: The ownership matrix gives segment 15 no page (`app/memory/page.tsx` belongs to segment 06), so mounting the bar would have edited a file this segment does not own. The palette reuses the same search route for its top five, so search is live; the dedicated surface needs a page owner.
when: 2026-11-01
-->
