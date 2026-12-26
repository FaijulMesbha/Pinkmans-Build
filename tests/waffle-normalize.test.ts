/**
 * Segment 22 · task 22.1 — the SEARCH FORM.
 *
 * A table of real textbook spellings: vocalised Arabic against its bare
 * form, the presentation forms a PDF emits, the alef/yaa/taa-marbuta
 * variants, tatweel, the two Arabic digit sets — and, just as important, the
 * two scripts that must NOT move: Bangla (marks preserved) and Malay/Latin.
 * Idempotence is pinned across the whole table because `rebuildSearchIndex`
 * re-projects rows an older build already normalised.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { detectScript, normalizeForSearch } from "../src/core/waffle/normalize.ts";

interface Row {
	/** What the row proves — printed in the test name. */
	why: string;
	/** Stored/typed text, exactly as written. */
	input: string;
	expected: string;
}

/** The row table (well over the brief's twenty). Each expected value was
 *  derived from the fold it exercises, not from running the function. */
const ROWS: readonly Row[] = [
	// ── Vocalised → bare: the two textbook failures this segment exists for.
	{
		why: "harakat + tanween strip",
		input: "كِتَابٌ",
		expected: "كتاب",
	},
	{
		why: "sukun, damma and maddah fold",
		input: "الْقُرْآن",
		expected: "القران",
	},
	{
		why: "shadda and fatha strip",
		input: "مُدَرِّس",
		expected: "مدرس",
	},
	{
		why: "tanween fatha + taa marbuta",
		input: "رَحْمَةً",
		expected: "رحمه",
	},
	{
		why: "superscript alef strips",
		input: "هٰذَا",
		expected: "هذا",
	},
	{
		why: "tatweel strips from the middle of a word",
		input: "كـــتاب",
		expected: "كتاب",
	},
	// ── Presentation forms: what a PDF's text layer emits.
	{
		why: "isolated presentation forms fold to base letters",
		input: "ﺍﻟﻜﺘﺎﺏ",
		expected: "الكتاب",
	},
	{
		why: "the lam-alef ligature folds to two letters",
		input: "ﻻ",
		expected: "لا",
	},
	{
		why: "presentation forms plus harakat in one word",
		input: "ﺍﻟْﻘُﺮْﺁﻥ",
		expected: "القران",
	},
	// ── Alef variants (search only, so مدرسه finds مدرسة).
	{
		why: "alef with hamza above folds",
		input: "أحمد",
		expected: "احمد",
	},
	{
		why: "alef with hamza below folds",
		input: "إسلام",
		expected: "اسلام",
	},
	{
		why: "alef with maddah folds",
		input: "آمن",
		expected: "امن",
	},
	{
		why: "alef wasla folds",
		input: "ٱلْحَمْدُ",
		expected: "الحمد",
	},
	{
		why: "alef maqsura folds to yaa",
		input: "مصطفى",
		expected: "مصطفي",
	},
	{
		why: "taa marbuta folds to haa",
		input: "مدرسة",
		expected: "مدرسه",
	},
	// ── Digits.
	{
		why: "Arabic-Indic digits become ASCII",
		input: "١٢٣",
		expected: "123",
	},
	{
		why: "Persian digits become ASCII",
		input: "۱۲۳",
		expected: "123",
	},
	{
		why: "a year in Arabic-Indic digits survives as a number",
		input: "سنة ٢٠٢٦",
		expected: "سنه 2026",
	},
	// ── Zero-width marks a copy-paste drags along.
	{
		why: "zero-width space/hide/joiner strip",
		input: "كتاب\u200B\u200E\u200D",
		expected: "كتاب",
	},
	{
		why: "the word joiner strips",
		input: "كتاب\u2060",
		expected: "كتاب",
	},
	// ── MUST NOT MOVE: Bangla (remove_diacritics 0 exists for this) ────────
	{
		why: "Bangla vowel signs and hasanta survive untouched",
		input: "আজকের সকালটা খুব শান্ত ছিল",
		expected: "আজকের সকালটা খুব শান্ত ছিল",
	},
	{
		why: "Bangla conjuncts stay composed",
		input: "বাংলা ভাষা",
		expected: "বাংলা ভাষা",
	},
	// ── MUST NOT MOVE: Malay/Latin.
	{
		why: "Malay reduplication keeps its hyphen",
		input: "rumah-rumah",
		expected: "rumah-rumah",
	},
	{
		why: "Malay affixes keep their letters",
		input: "membaca buku nota",
		expected: "membaca buku nota",
	},
	{
		why: "Latin accents are not stripped",
		input: "café résumé",
		expected: "café résumé",
	},
	{
		why: "English is unchanged",
		input: "The quiet café with the good croissant",
		expected: "The quiet café with the good croissant",
	},
	// ── Structure.
	{
		why: "punctuation and the 16:9 ratio survive",
		input: "ratio 16:9 crop",
		expected: "ratio 16:9 crop",
	},
	{
		why: "a mixed Arabic/Latin line keeps both sides",
		input: "الْقُرْآن LQAD 2002",
		expected: "القران LQAD 2002",
	},
	{
		why: "empty stays empty",
		input: "",
		expected: "",
	},
	{
		why: "whitespace-only stays whitespace",
		input: "  \n\t",
		expected: "  \n\t",
	},
];

describe("normalizeForSearch", () => {
	for (const row of ROWS) {
		it(`${row.why}: ${JSON.stringify(row.input)} → ${JSON.stringify(row.expected)}`, () => {
			assert.equal(normalizeForSearch(row.input), row.expected);
		});
	}

	it("is idempotent across the whole table", () => {
		for (const row of ROWS) {
			const once = normalizeForSearch(row.input);
			assert.equal(normalizeForSearch(once), once, `twice ≠ once for ${JSON.stringify(row.input)}`);
		}
	});

	it("makes the two spellings of one Arabic word land on the same form", () => {
		const bare = normalizeForSearch("كتاب");
		for (const spelling of ["كِتَابٌ", "كِتَاب", "كتاب", "كــتاب", "ﻜﺘﺎﺏ"]) {
			assert.equal(normalizeForSearch(spelling), bare, spelling);
		}
	});

	it("keeps Bangla text byte-identical after NFKC (no accidental folding)", () => {
		// The FTS tokenizer runs `remove_diacritics 0`; if this function ate a
		// combining mark, Bangla search would silently regress (brief 22.1.5).
		const bangla = "আমি বাংলায় গান গাই";
		assert.equal(normalizeForSearch(bangla), bangla.normalize("NFKC"));
	});

	it("leaves the display form alone — it is a projection, not storage", () => {
		const vocalised = "الْقُرْآنُ الْكَرِيمُ";
		const normalized = normalizeForSearch(vocalised);
		assert.notEqual(normalized, vocalised, "the search form drops the harakat");
		assert.equal(vocalised, "الْقُرْآنُ الْكَرِيمُ", "the stored/displayed string never changes");
	});
});

describe("detectScript", () => {
	const cases: Array<{ why: string; input: string; expected: ReturnType<typeof detectScript> }> = [
		{ why: "Arabic-only", input: "الْقُرْآنُ الْكَرِيمُ", expected: "ar" },
		{ why: "Arabic with a Latin code", input: "سورة البقرة LQAD 2002", expected: "mixed" },
		{ why: "plain English", input: "the quiet cafe with the good croissant", expected: "en" },
		{ why: "Malay function words", input: "Buku nota ini untuk kuliah", expected: "ms" },
		{ why: "Malay reduplication", input: "rumah-rumah dan kedai", expected: "ms" },
		{ why: "no letters reads as the interface's language", input: "", expected: "en" },
		{ why: "digits only reads as English", input: "2002", expected: "en" },
		{ why: "Bangla is not one of the studied scripts", input: "শান্ত", expected: "en" },
	];

	for (const testCase of cases) {
		it(`${testCase.why}: ${JSON.stringify(testCase.input)} → ${testCase.expected}`, () => {
			assert.equal(detectScript(testCase.input), testCase.expected);
		});
	}

	it("never decides alone: it reports a hint, not a language", () => {
		// The contract is deliberately weak (language addendum L2/L4): the
		// material/attachment language always wins over this hint.
		assert.equal(detectScript("rumah"), "en", "one ordinary Latin word is not evidence of Malay");
		assert.equal(detectScript("dan"), "ms", "a Malay function word is");
	});
});
