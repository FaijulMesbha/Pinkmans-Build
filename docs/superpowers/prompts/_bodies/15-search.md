---
# SEGMENT 15 — Search: keyword, semantic, UI

**Prompt id:** `15-search` · **Depends on:** 05, 08, 09, 13 · **Unblocks:** 16
**Estimated work:** ~110k tokens · **Plan:** "Segment 15"

## Why

The memory bank's promise is "find it by describing it". Keyword search finds the words you
typed; semantic search finds the thing you cannot name. Both, in one box.

## Your tasks

### 15.1 — query parsing, keyword search

**Create:** `src/server/waffle/search.ts`, `src/core/waffle/query.ts`;
`tests/waffle-search.test.ts`.

```ts
export function parseQuery(q: string): { text: string; filters: { kind?: string; tag?: string; project?: string; dueBefore?: string; dueAfter?: string } };
export function searchAll(q: string, mode: "keyword"|"meaning"|"merged", opts?: { limit?: number }): Promise<SearchResults>;
```

- Operators: `kind:`, `tag:`, `project:`, `due:<7d`, `due:>2026-11-01`, `before:`, `after:`,
  quoted phrases. Unknown `key:value` is text, not an error.
- FTS5 query building: escape user text, split into terms, join with `AND`; a 1–2 character
  query falls back to `LIKE '%q%'` over `search_index.title/body` (test it).
- `bm25(search_fts, 4.0, 1.0, 2.0)`; filters applied in SQL where possible.
- Results: `{ ownerType, ownerId, title, snippet, score, dueAt? }`.

### 15.2 — semantic search and fusion

**Modify:** `search.ts`; **create** `src/core/waffle/fusion.ts`,
`app/api/waffle/search/route.ts`; `tests/waffle-search-merge.test.ts`.

- `meaning` mode: embed the query (`query: ` prefix), cosine over stored vectors
  (segment 08), top 50.
- `merged` (default): reciprocal rank fusion of the keyword and vector lists, `k = 60`,
  then a small recency boost; dedupe by owner.
- No model provisioned → keyword results only, no error.
- Route: `GET /api/waffle/search?q&mode&limit` returns grouped
  `{ tasks: [], entries: [], academic: [] }` with stable ids.

### 15.3 — search UI

**Create:** `components/waffle/search-bar.tsx`, `search-results.tsx`; **modify**
`components/waffle/command-palette.tsx`; `tests/search-ui.test.ts`.

- The bar debounces 150 ms, has a `Keyword / Meaning` toggle (default merged), groups
  results, and never blocks typing.
- Selecting a result opens the right drawer (task, entry, or the academic page).
- Empty state: "nothing yet — try fewer words" for no hits; an honest line when semantic is
  unavailable.
- The command palette reuses the same search function for its top 5 results.

## Pitfalls

- Never interpolate raw user input into `MATCH` without escaping `"` and balancing it.
- Do not load every vector for every keystroke: cache the `Float32Array` per process and
  refresh on write (segment 08 already does this — reuse it).
- Snippets: build them in JS from the source text (FTS5 `snippet()` needs content; we use
  external content, so it works only if `search_index` is the content table — either way,
  keep the output HTML-free and highlight client-side).
- Tests: seed entries/tasks, assert ordering and grouping; a fake embedder for the semantic
  path.
- Search must include Bangla text from transcripts; do not strip non-ASCII.

## Acceptance

- Typing a Bangla word finds the transcribed voice note.
- Describing a memory ("the quiet café with the good croissant") finds it by meaning.
- A 2-character query returns substring matches.
- Full gates green.
