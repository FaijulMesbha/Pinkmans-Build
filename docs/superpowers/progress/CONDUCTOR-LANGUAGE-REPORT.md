# Conductor report — language waves W7–W10 (2026-11-01)

Conducted end to end: four waves, one segment each, four merges, one real gate failure
repaired under an approved deviation. The language work is complete and green at
**3643/3643**. W11–W14 (phone + hardening) were **not** started, as instructed.

## Waves merged

| Wave | Segment | Merge commit | Suite |
|---|---|---|---|
| W7 | 22 multilingual text core | `25a02a1` | 3515/3515 |
| W8 | 23 course material | `19c94bb` | 3568/3568 |
| W9 | 24 language-aware teaching | `0ea2a1d` | 3599/3599 |
| W10 | 25 study-plan import | `785e742` | 3643/3643 |

Every wave ran `tsc` 0, `eslint` 0 and the full suite with no failures. Per-segment commits
and gates are in `waffle-core-progress.md` §1; each segment's detail (tasks, evidence,
handoffs) is in `progress/seg/<NN>-<slug>.md`. Deviations **29–37** are rows in
`docs/waffle.md`. No worktrees were left behind; the `waffle/seg-22…25` branches are kept
for audit.

## What now works for Arabic

- **Search finds what a textbook contains.** `normalizeForSearch` (NFKC → harakat/tanween/
  shadda/sukun/superscript-alef/tatweel/zero-width stripped → `أ إ آ ٱ → ا`, `ى → ي`,
  `ة → ه` → Arabic-Indic/Persian digits → ASCII) is applied to every `search_index` write
  and to every query, both directions: `كتاب` finds `كِتَابٌ`, `القرآن` finds `الْقُرْآن`,
  and `الكتاب` finds a PDF's presentation form `ﺍﻟﻜﺘﺎﺏ`. Stored and displayed text keeps its
  harakat — only the index holds the fold. A pre-22 database repairs itself once on the
  first search.
- **RTL presentation.** `dir="auto"` on prose, titles, inputs, snippets and transcripts;
  `<bdi>` isolates Latin tokens inside a right-to-left line; the UI font stack gained
  `"Noto Naskh Arabic", "Noto Sans Arabic", "Amiri"` as system fallback (no bundled font, no
  AppImage growth). The interface itself stays English/LTR, per the addendum.
- **Arabic PDFs.** Line reconstruction orders RTL runs right-to-left, folds presentation
  forms with NFKC, and flags a page whose text layer looks broken for OCR instead of
  silently reversing it.
- **OCR** accepts `ara` (and `eng+ara`); a missing traineddata degrades to the existing
  "unavailable" result, never a network fetch.
- **Teaching and quizzing.** A session language (`ChatSettings.language`) composed at runtime
  as a directive: Arabic for examples, drills and quiz items; English for explanations and
  corrections; new words glossed and transliterated. Set from the draft picker, the session
  chip, or the course page; a course's language is inherited by new sessions.
- **Study plans** parse Arabic syllabus lines and Arabic-Indic digits; titles are sliced from
  the original text so they keep their harakat.

## What now works for Bahasa Melayu

- Search behaviour is unchanged (exact words, hyphenated reduplication) and the semantic
  path is the bridge for affixed forms; the tokenizer was deliberately left alone.
- Malay slides (`.pptx`) upload as course material, parse deterministically, segment,
  index, and are searchable as one grouped hit per material with a page anchor.
- OCR accepts `msa`; a per-material/per-attachment language defaults to `eng`.
- Teaching/quizzing in Malay through the same runtime directive.
- Study plans understand Malay: `tarikh`/`akhir`/`sebelum` markers, Malay month names,
  `markah`/`weight`, and date formats `DD/MM` and `D Month YYYY`.

## Course material and study plans (both languages)

- Upload PDF/PPTX/DOCX/MD/TXT (100 MB cap, MIME or extension allowlist) to a course; the
  original, `text.md` and `segments.json` live under `data/materials/<id>/`; delete removes
  rows, directory and search hits; re-parse is idempotent.
- "Teach this" opens a chat with the material's absolute `text_path` and a fixed instruction
  (title, course, language).
- Study plan: upload → rule-based extraction (no LLM) → preview with confidence → inline
  edit → confirm. Confirm is idempotent (re-confirm creates nothing twice) and creates
  assessments, readings and tasks through the existing stores.

## Deferred owner acceptance (recorded, not faked)

1. **Models.** The real multilingual embedding model and the `eng`/`ara`/`msa` tesseract
   traineddata are downloaded only when the owner presses **Settings → ML → Download
   models**. All tests use the fake embedder and a stubbed OCR path.
2. **The real files.** Uploading the actual **LQAD 2002 PDF** and the **Malay slides** is the
   owner's step. Then one manual pass: upload → search an Arabic word → "Teach this". No real
   material exists in the repo; fixtures prove the code path.
3. **One real chat turn in Arabic and one in Malay** to check model prose (harakat,
   transliteration, quiz posing). The suite pins the composed directive, not model output.
4. **One real syllabus upload** (preview → edit → confirm) on the owner's own file.
5. **Host re-deploy** when the host is back — everything above ran on this machine (W6's
   host deploy was blocked offline; see `progress/seg/17-deployment.md`).
6. **Phone waves.** W11 (18 notifications), W12 (19 capture/voice), W13 (20 widget/geofence)
   and W14 (21 hardening) are untouched and still need the owner's device.

## Gate notes

- **W8 first gate failed for a real reason:** `tests/waffle-schema.test.ts` pinned the exact
  `courses` columns and migration 2 added `courses.language`. Repaired under deviation #33
  (one expected-column entry), the same narrow pattern as #30. The conductor stopped, the
  owner approved, then `finish W8` was re-run cleanly.
- **Two load-sensitive tests flaked once each** during full-suite gates and passed standalone
  (three runs) and on the next full run: `tests/browser-service-readiness.test.ts` (4 polls
  instead of 3) and `tests/gcal-sync.test.ts` (2 events instead of 1). Neither touches
  language code; both are timing races under full-suite load on this laptop.

## Deviations taken (all in `docs/waffle.md`)

| # | One line |
|---|---|
| 29 | Pre-22 index repair runs lazily on the first read instead of a migration/route (no owned home). |
| 30 | 22 updated two assertions in 02's `tests/settings-waffle.test.ts` for `waffle.ocrLanguages`. |
| 31 | Material segments index under `IndexOwnerType = OwnerType \| "material_segment"`, not a widened `OwnerType` (15's palette map would fail tsc). |
| 32 | Course language is written by `PATCH /api/waffle/materials/course-language` (OWNERSHIP omits 13's `_shared.ts`). |
| 33 | 23 appended `language` to 02's `courses` schema pin (migration 2). |
| 34 | A settings PUT that omits `language` keeps the stored language; explicit `null` clears it. |
| 35 | 24 touched `src/server/chat-handler.ts` (one option line) and `components/new-session.tsx` (optional prop) — owner-approved; no segment owns them. |
| 36 | 25 updated three version assertions in 23's migration test for schema v3. |
| 37 | Study-plan confirm emits one batch `waffle-changed` plus each created entity's own (N+1, cannot suppress from 25's files). |

## Resume

```bash
cd /home/waffle/learnharness-rebuild/app
export PATH="$HOME/tools/node26/bin:$PATH"
node docs/superpowers/prompts/_wave.mjs start W11   # 18 Android notifications — needs the phone
```

Then `finish W11`, and the same pair for W12 (`start W12`), W13, W14. The host must be back
and reachable for W11's notification path and W14's hardening pass.
