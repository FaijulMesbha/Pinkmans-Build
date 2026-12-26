/**
 * WAFFLE CORE — THE SEARCH FORM (segment 22, language addendum L1/L2).
 *
 * ONE pure text function decides what the indexer and the query builder feed
 * to FTS5. Text is STORED exactly as written (the display law, L1) and this
 * function is applied on both sides of the match:
 *
 *   stored "كِتَابٌ"  → "كتاب"      query "كتاب"        → "كتاب"
 *   stored "الْقُرْآن" → "القران"    query "القرآن"       → "القران"
 *   stored "ﺍﻟﻜﺘﺎﺏ"  → "الكتاب"     query "الكتاب"       → "الكتاب"
 *
 * The four folds (L1), in order:
 *   1. NFKC — folds Arabic PRESENTATION forms (what a PDF's text layer emits)
 *      and Latin ligatures to their base letters. It also composes decomposed
 *      hamza/maddah sequences, so steps 2–3 see single code points.
 *   2. Strip the vocalisation an Arabic textbook prints: harakat, tanween,
 *      shadda, sukun (`\u064B-\u065F`), superscript alef (`\u0670`), tatweel
 *      (`\u0640`) and the zero-width marks a copy-paste drags along
 *      (`\u200B-\u200F`, `\u2060`).
 *   3. Unify the alef variants (`أ إ آ ٱ` → `ا`), alef maqsura (`ى` → `ي`) and
 *      taa marbuta (`ة` → `ه`) — SEARCH ONLY, so `مدرسه` finds `مدرسة`.
 *   4. Arabic-Indic (`٠-٩`) and Persian (`۰-۹`) digits → ASCII digits.
 *
 * WHAT IT MUST NOT DO: strip Bangla combining marks (the FTS tokenizer keeps
 * `remove_diacritics 0` for exactly that reason), strip Latin accents, or
 * fold Malay letters. Bangla and Malay search keep their pre-22 behaviour.
 *
 * IDEMPOTENT BY CONSTRUCTION: every fold maps into its own image (NFKC is
 * idempotent; the stripped ranges are disjoint from the folded letters; the
 * unified letters and ASCII digits are fixed points), so a row that was
 * normalised by an older build can be re-normalised without drift.
 *
 * PURE: no clock, no I/O, no React — safe for `src/core/waffle/*`.
 */

/** The languages this app studies (LQAD Arabic, Bahasa Melayu) plus the
 *  interface's English. */
export type WaffleScript = "ar" | "ms" | "en" | "mixed";

/** `\u064B-\u065F` harakat/tanween/shadda/sukun, plus superscript alef,
 *  tatweel and the zero-width marks. Kept as code-point comparisons so the
 *  scan is one pass and no regex engine state is involved. */
function isStrippedMark(code: number): boolean {
	return (
		(code >= 0x064b && code <= 0x065f) ||
		code === 0x0670 ||
		code === 0x0640 ||
		(code >= 0x200b && code <= 0x200f) ||
		code === 0x2060
	);
}

/** Search-only letter unification (step 3). */
function foldLetter(char: string): string {
	switch (char) {
		case "\u0623": // أ alef with hamza above
		case "\u0625": // إ alef with hamza below
		case "\u0622": // آ alef with maddah
		case "\u0671": // ٱ alef wasla
			return "\u0627"; // ا
		case "\u0649": // ى alef maqsura
			return "\u064a"; // ي
		case "\u0629": // ة taa marbuta
			return "\u0647"; // ه
		default:
			return char;
	}
}

/** Arabic-Indic (`٠-٩`) and Persian (`۰-۹`) digits → ASCII (step 4). */
function foldDigit(code: number): string | null {
	if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660);
	if (code >= 0x06f0 && code <= 0x06f9) return String(code - 0x06f0);
	return null;
}

/**
 * The search form of `text`. NEVER write this over stored or displayed text:
 * it is a projection, computed on the index write and on the query.
 */
export function normalizeForSearch(text: string): string {
	if (text === "") return "";
	// NFKC first: presentation forms become base letters, and a decomposed
	// hamza/maddah composes into the single code point step 3 folds.
	let out = "";
	for (const char of text.normalize("NFKC")) {
		const code = char.codePointAt(0) ?? 0;
		if (isStrippedMark(code)) continue;
		const digit = foldDigit(code);
		out += digit ?? foldLetter(char);
	}
	return out;
}

/** Arabic-block letters (the ranges an Arabic/Malay textbook's script lives
 *  in: Arabic, Supplement, Extended-A, presentation forms). */
function isArabicLetter(code: number): boolean {
	return (
		(code >= 0x0620 && code <= 0x064a) ||
		(code >= 0x066e && code <= 0x06d3) ||
		(code >= 0x06d5 && code <= 0x06ff) ||
		(code >= 0x0750 && code <= 0x077f) ||
		(code >= 0x08a0 && code <= 0x08ff) ||
		(code >= 0xfb50 && code <= 0xfdff) ||
		(code >= 0xfe70 && code <= 0xfeff)
	);
}

function isLatinLetter(code: number): boolean {
	return (
		(code >= 0x0041 && code <= 0x005a) ||
		(code >= 0x0061 && code <= 0x007a) ||
		(code >= 0x00c0 && code <= 0x024f) || // Latin-1 Supplement + Extended-A/B
		(code >= 0x1e00 && code <= 0x1eff) // Latin Extended Additional
	);
}

/**
 * Malay function words a Latin line needs to carry before it reads as Malay
 * rather than English. Small and deliberately unambiguous — script cannot
 * tell the two apart, and this is a DEFAULT HINT, never a decision (the
 * material/attachment language always wins, L2/L4).
 */
const MALAY_MARKERS = new Set([
	"dan",
	"yang",
	"untuk",
	"dengan",
	"tidak",
	"adalah",
	"daripada",
	"kepada",
	"kerana",
	"boleh",
	"sudah",
	"telah",
	"atau",
	"juga",
	"saya",
	"anda",
	"kami",
	"kita",
	"ialah",
	"belum",
]);

/**
 * A rough script hint for DEFAULTS only (never a decision): counts
 * Arabic-block versus Latin letters, and reads a Latin-only line as Malay
 * when it carries a Malay function word. An empty/no-letter string reads as
 * English, the interface's language.
 */
export function detectScript(text: string): WaffleScript {
	let arabic = 0;
	let latin = 0;
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		if (isArabicLetter(code)) arabic += 1;
		else if (isLatinLetter(code)) latin += 1;
	}
	if (arabic > 0 && latin > 0) return "mixed";
	if (arabic > 0) return "ar";
	if (latin === 0) return "en";

	// Lower-cased word scan on the Latin side only: digits and punctuation
	// never decide a language.
	const words = text.toLowerCase().match(/[\p{Script=Latin}]+/gu) ?? [];
	for (const word of words) {
		if (MALAY_MARKERS.has(word)) return "ms";
	}
	return "en";
}
