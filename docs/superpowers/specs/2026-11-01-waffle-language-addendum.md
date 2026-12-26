# Addendum — Arabic and Bahasa Melayu study material

**Status:** owner-requested 2026-11-01, after the app-side engine (W0–W6) shipped. This
addendum extends the frozen design; it does not replace it.
**Why:** the owner studies **Arabic** (LQAD 2002 textbook, Arabic script with harakat) and
**Bahasa Melayu** (slides) this semester, and needs to upload each course's material so the
app can teach it, quiz it, and let him look things up by search. He also wants an optional
study-plan upload per course.

## What the current build does and does not do

Measured against the running build on 2026-11-01:

| Capability | Current behaviour |
|---|---|
| Keyword search, Arabic | **Fails.** FTS is `unicode61 remove_diacritics 0` + NFC. `كتاب` does not find `كِتَابٌ`; `القرآن` does not find `الْقُرْآن`; a PDF's presentation forms (`ﺍﻟﻜﺘﺎﺏ`) match nothing. |
| Keyword search, Malay | Exact words match; reduplication (`rumah-rumah`) matches `rumah`; affixed forms (`membaca` vs `baca`) do not. Semantic search is the bridge. |
| OCR | `eng` only; `ara`/`msa` traineddata are not provisioned. |
| RTL rendering | No `dir` attributes, no Arabic font fallback; mixed Arabic/Latin lines reorder unpredictably. |
| Arabic PDF text | Line reconstruction sorts runs left→right; PDFs also emit presentation forms. Arabic pages can come out reversed or scrambled, silently. |
| Teaching / quizzing language | Nothing sets a target language; the teacher and practice prompts have no language directive. The models can do it; the app never asks. |
| Course material | No upload linked to a course. The only import is the global notes import, which runs full LLM extraction (wrong for a 300-page book) and does not index the text for search. |
| Study plan | Absent. |

## Decisions

- **L1 — display vs search form.** Text is stored exactly as written. A separate **search
  form** is computed: NFKC (folds Arabic presentation forms to base letters), strip Arabic
  harakat/tanween/shadda/sukun/superscript-alef/tatweel/zero-width, unify `أ إ آ ٱ → ا`,
  `ى → ي`, `ة → ه` (search only), Arabic-Indic and Persian digits → ASCII. Malay needs no
  special folding; the tokenizer's case folding and hyphen splitting already work.
- **L2 — one tokenizer.** FTS stays `remove_diacritics 0` (it preserves Bangla marks) and
  L1 is applied in code on index and on query. No tokenizer change, no re-tokenisation of
  existing rows beyond a rebuild.
- **L3 — RTL is a presentation concern.** `dir="auto"` on prose, inputs, titles and
  snippets, `<bdi>` around inline tokens, and an Arabic-capable fallback in the font stack
  (`"Noto Naskh Arabic", "Noto Sans Arabic", "Amiri"`). The **interface stays English** —
  the owner is learning the languages, not switching the app to them.
- **L4 — OCR languages.** `eng`, `ara`, `msa`; a per-material/per-attachment language;
  default `eng`. Missing traineddata degrades to "OCR unavailable for this language".
- **L5 — material is a file plus parsed segments, not a graph extraction.** Upload →
  parse (deterministic, no LLM) → store the original, `segments.json`, and a readable
  `text.md` → index each segment for search → link to a course. Teaching reads the stored
  text through the agent's existing read/grep tools. Extracting a whole textbook into the
  knowledge graph is **not** automatic; it stays an explicit per-chapter action for later.
  This is the difference between a five-minute upload and a multi-hour, multi-dollar run.
- **L6 — Arabic PDF care.** RTL-aware line reconstruction (runs ordered right→left on RTL
  lines) and NFKC folding in `source-parse.ts`; a page whose text layer looks broken is
  flagged for OCR (`ara`) instead of being silently reversed.
- **L7 — teaching and quizzing in the target language.** A per-course/session language
  directive: Arabic or Malay for examples, drills and quiz items; English for explanations
  and corrections; new words glossed and transliterated. The directive is composed at
  runtime, never baked into the base prompts.
- **L8 — study plan.** Upload a syllabus/study plan → parse → rule-based extraction
  (dates, weeks, assessment names, weights) → optional DeepSeek structuring → preview →
  confirm → assessments, readings and tasks. Never auto-created without confirmation.

## Non-goals

Arabic morphology/stemming, Jawi, full UI internationalisation, automatic whole-book graph
extraction, and training or fine-tuning any model.

## Risks

- Tesseract's Arabic quality on vocalised text is mediocre; the PDF text layer is the
  primary path and OCR is the fallback.
- Some Arabic PDFs have unusable text layers (outlines, wrongly encoded fonts). The parser
  must flag rather than guess; the owner can then OCR the pages.
- Embedding quality for Arabic/Malay must be measured on real samples. The configured model
  is multilingual; if it proves weak, the addendum's fallback is a larger multilingual e5
  variant, not a provider embedder.
- A 300-page book is thousands of segments; indexing must batch and the UI must group
  results by material and anchor, never list raw segments.

## Segments

| Segment | Scope | Wave |
|---|---|---|
| 22 | Multilingual text core: normalization, FTS, OCR languages, RTL presentation | W7 |
| 23 | Course material: upload book/slides, parse, link, index, teach | W8 |
| 24 | Language-aware teaching and quizzes | W9 |
| 25 | Study-plan import | W10 |

The phone waves (18–20) and hardening (21) move behind these: W11–W14.
