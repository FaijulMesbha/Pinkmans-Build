---
# SEGMENT 22 — Multilingual text core (Arabic, Bahasa Melayu)

**Prompt id:** `22-multilingual` · **Depends on:** 05, 07, 08, 15 · **Unblocks:** 23
**Estimated work:** ~90k tokens · **Plan:** the language addendum §L1–L4

## Why — measured, not assumed

On the current build I ran the real tokenizer:

```
stored "كِتَابٌ"   query "كتاب"   -> 0 rows
stored "الْقُرْآن" query "القرآن" -> 0 rows
stored "ﺍﻟﻜﺘﺎﺏ"  query "الكتاب" -> 0 rows   (presentation forms, what PDFs emit)
stored "rumah-rumah" query "rumah" -> 1 row
```

Arabic search is broken for exactly the two things an Arabic textbook does: harakat and
PDF presentation forms. Malay keyword search works for exact words; affixed forms need the
semantic path. This segment fixes the text core; segment 23 uses it for course material.

## Your tasks

### 22.1 — the search form (pure core)

**Create:** `src/core/waffle/normalize.ts`, `tests/waffle-normalize.test.ts`.

```ts
export function normalizeForSearch(text: string): string;
export function detectScript(text: string): "ar" | "ms" | "en" | "mixed";
```

`normalizeForSearch` is **search-only** — it never touches stored or displayed text:
1. `NFKC` (folds Arabic presentation forms to base letters).
2. Strip Arabic harakat/tanween/shadda/sukun (`\u064B-\u065F`), superscript alef
   (`\u0670`), tatweel (`\u0640`), and zero-width marks (`\u200B-\u200F`, `\u2060`).
3. Unify `[أإآٱ] → ا`, `ى → ي`, `ة → ه` (search only — it makes `مدرسه` find `مدرسة`).
4. Arabic-Indic digits `٠-٩` and Persian `۰-۹` → ASCII.
5. **Do not** strip Bangla combining marks, Latin accents, or Malay letters. Bangla
   search must behave exactly as before.

`detectScript` is a rough heuristic for defaults (counts Arabic-block vs Latin letters);
it never decides alone — the material/attachment language wins.

Tests: a table of at least 20 rows (vocalised vs bare, presentation forms, alef variants,
taa marbuta, tatweel, Arabic-Indic digits, Bangla untouched, Malay untouched, empty,
mixed). Idempotence: normalizing twice equals normalizing once.

### 22.2 — wire it into search

**Modify:** `src/server/waffle/search-index.ts`, `src/server/waffle/search.ts`,
`src/core/waffle/query.ts`.

- Every `search_index` write stores `normalizeForSearch(...)` of title/body/extra. Keep
  the display text in the source tables (snippets come from there).
- Every MATCH query normalizes the user's text the same way, before escaping.
- `rebuildSearchIndex()` re-projects every row through the normalizer; call it once from a
  small migration step or a one-shot route, so existing rows are fixed (the local DB is
  new, but the host's is not).
- Keep bm25 weights and the LIKE fallback unchanged.

Tests (`tests/waffle-arabic-search.test.ts`): insert an entry with `كِتَابٌ` and one with
`الْقُرْآن` and one with `ﺍﻟﻜﺘﺎﺏ`; `searchKeyword("كتاب")`, `searchKeyword("القرآن")`,
`searchKeyword("الكتاب")` each find theirs; Malay `rumah` finds `rumah-rumah`; a Bangla
entry still matches exactly as before; a query with harakat finds a bare stored word (the
symmetry both ways).

### 22.3 — OCR languages

**Modify:** `src/server/waffle/ml/ocr-worker.ts`, `src/server/waffle/ml/provision.ts`,
`src/core/settings.ts` (append `waffle.ocrLanguages`, default `["eng"]`; allowed `eng`,
`ara`, `msa`).

- The OCR payload carries `lang`; the worker accepts `eng`, `ara`, `msa`, and `+`
  combinations (`eng+ara`) — tesseract.js takes them.
- Provision downloads `eng`, `ara`, `msa` traineddata into `data/models/tessdata` when the
  owner presses the button; each is independent (one missing language degrades only that
  language).
- No network at OCR time, ever.

Tests: language selection from the payload; a missing traineddata returns the existing
"unavailable" shape; `provision` lists all three.

### 22.4 — RTL presentation

**Modify:** `app/globals.css`; `components/waffle/{entry-drawer,inbox-list,capture-dialog,task-row,task-drawer,search-results,media-strip}.tsx`;
`components/chat.tsx`; `components/md-blocks.tsx`.

- Add an Arabic-capable fallback to the prose and UI font stacks:
  `"Noto Naskh Arabic", "Noto Sans Arabic", "Amiri"` before the generic fallback. Do not
  bundle a font (system fallback only) and do not change the Latin fonts.
- `dir="auto"` on: prose containers, the capture textarea, entry/body/title text,
  search snippets, task titles, chat message prose, and OCR transcript folds.
- Wrap inline mixed tokens (project codes, ids, times) in `<bdi>` where they sit inside an
  RTL line.
- Do **not** set `dir="rtl"` on the app, the sidebar, or any chrome: the interface stays
  English/LTR.

Tests (`tests/waffle-rtl.test.tsx`): render pins for an Arabic entry (the prose element
carries `dir="auto"`), a mixed title (the Latin token is inside `bdi`), and the CSS contains
the Arabic fallback. No snapshot of glyphs.

### 22.5 — embedding sanity

**Create:** `tests/waffle-multilingual-embeddings.test.ts`.

With the fake embedder, prove an Arabic entry and an Arabic query are embedded and ranked
(the code path is language-agnostic); with the real model, only a manual acceptance note
(the owner downloads models). Do not download a model in tests.

## Pitfalls

- Never normalize the stored text. If a test asserts the stored body changed, the test is
  wrong.
- `remove_diacritics 0` stays. Changing it would strip Bangla vowel signs.
- The taa-marbuta fold is search-only and can create false positives (a real word spelled
  with ه). Accept it; do not apply it to display.
- `NFKC` also folds Latin ligatures; that is fine for search.
- `dir="auto"` on a container whose first strong character is Latin will still render LTR —
  that is correct. Do not force RTL per element.
- Do not add a font file to the repo; the AppImage should not grow for this.

## Acceptance

- The three failing queries above now return their rows; Bangla and Malay behaviour is
  unchanged.
- An Arabic entry renders right-aligned in the drawer/inbox and a mixed title does not
  reorder its Latin token.
- OCR can be provisioned for `ara` and `msa`.
- tsc, eslint, and your test files green.
