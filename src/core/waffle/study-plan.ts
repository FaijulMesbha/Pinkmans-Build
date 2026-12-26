/**
 * WAFFLE CORE — STUDY-PLAN EXTRACTION (segment 25, language addendum L8).
 *
 * A course hands out a study plan: week-by-week topics, assessment names,
 * dates and weights. This module turns the ALREADY PARSED material segments
 * (`material_segments`, segment 23) into a deterministic, editable preview.
 * It never writes anything, never calls a model, and never invents a date or
 * a weight: what the rules cannot read stays `null` and the row is marked
 * `confidence: "low"` so the owner fixes it in the preview.
 *
 * THE RULES, in order, per non-empty line:
 *   1. An assessment word (English, Malay, Arabic) → `assessment`;
 *   2. a reading verb at the start, or a page reference → `reading`;
 *   3. otherwise a line that carries a date (or `Week N`) → `task`;
 *   4. otherwise nothing (a heading, a lecturer's note, a stray line).
 *
 * DATES ARE LOCAL. A calendar date (explicit or `Week N`) becomes UTC at
 * local 00:00 in `opts.timeZone` through the core timezone bridge — never
 * `new Date("2026-11-05")`, never `setMonth`. A yearless date takes the
 * reference year; `Week N` is the reference date plus `N - 1` weeks. The
 * caller passes the course term's start as `now` when it has one, else the
 * clock — that is what "resolved against the course term's start date"
 * means for this pure signature.
 *
 * DIGITS: Arabic-Indic and Persian digits go through segment 22's
 * `normalizeForSearch` (the ONE normalizer), so `٢٠/١١` is the same date as
 * `20/11`. The normalizer's search folds are used for MATCHING only; the
 * displayed title stays as the source wrote it (the display law, L1).
 *
 * DETERMINISTIC: same segments + same reference clock + same zone → same
 * items, in segment order then line order.
 *
 * PURE: no React, no `node:*`, no IO.
 */

import { normalizeForSearch } from "./normalize.ts";
import { instantAt, zonedDate } from "./recurrence.ts";

/** What a preview line will become on confirm. */
export type PlanItemKind = "assessment" | "reading" | "task";

/** The assessment flavour the entity gets; `null` when the line named a
 *  word the academic kinds do not cover (e.g. "tutorial"). */
export type PlanAssessmentKind =
	| "assignment"
	| "quiz"
	| "exam"
	| "project"
	| "lab"
	| "presentation";

/** How sure the rules are: `low` means a human should look at the row. */
export type PlanConfidence = "high" | "low";

/** One extracted, unconfirmed line of a study plan. */
export interface PlanItem {
	kind: PlanItemKind;
	title: string;
	/** ISO-8601 UTC; an all-day date is local 00:00 in the extraction zone. */
	dueAt: string | null;
	/** The `Week N` the line named, when it named one. */
	week: number | null;
	weightPct: number | null;
	maxScore: number | null;
	assessmentKind: PlanAssessmentKind | null;
	/** The parsed material segment ("p3", "s12") the line came from. */
	sourceAnchor: string;
	confidence: PlanConfidence;
}

/** The three input shapes the store already has (`listMaterialSegments`). */
export interface PlanSegment {
	anchor: string;
	label: string;
	text: string;
}

export interface ExtractPlanOptions {
	/** The reference date for yearless dates and `Week N` (see module doc). */
	now: Date;
	/** The local zone all-day dates are pinned to (`Asia/Kuala_Lumpur`). */
	timeZone: string;
}

/** The UI/store vocabulary, in display order. */
export const PLAN_ITEM_KINDS: readonly PlanItemKind[] = ["assessment", "reading", "task"];

export const PLAN_ASSESSMENT_KINDS: readonly PlanAssessmentKind[] = [
	"assignment",
	"quiz",
	"exam",
	"project",
	"lab",
	"presentation",
];

// ---------------------------------------------------------------------------
// Months — English (the parser's own) and Malay (the courses' own)
// ---------------------------------------------------------------------------

const MONTHS: ReadonlyMap<string, number> = new Map<string, number>([
	["january", 1],
	["januari", 1],
	["jan", 1],
	["february", 2],
	["februari", 2],
	["feb", 2],
	["march", 3],
	["mac", 3],
	["mar", 3],
	["april", 4],
	["apr", 4],
	["may", 5],
	["mei", 5],
	["june", 6],
	["jun", 6],
	["july", 7],
	["julai", 7],
	["jul", 7],
	["august", 8],
	["ogos", 8],
	["aug", 8],
	["september", 9],
	["sep", 9],
	["sept", 9],
	["october", 10],
	["oktober", 10],
	["oct", 10],
	["november", 11],
	["nov", 11],
	["december", 12],
	["disember", 12],
	["dec", 12],
]);

/** Longest first, so `januari` wins over `jan`. */
const MONTH_ALT = [...MONTHS.keys()]
	.sort((a, b) => b.length - a.length || a.localeCompare(b))
	.map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
	.join("|");

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

interface AssessmentWord {
	/** Latin/Malay word, matched with `\\b` over the normalized scan. */
	latin?: RegExp;
	/** Arabic term, matched with `includes` (no `\\b` in Arabic script). */
	arabic?: string;
	kind: PlanAssessmentKind | null;
}

/**
 * Priority order: the more specific word wins. `Final Project` is a
 * project, `Final Exam` is an exam, `Lab test` is a lab, `Tutorial quiz`
 * is a quiz — so tutorial comes last.
 */
const ASSESSMENT_WORDS: readonly AssessmentWord[] = [
	{ latin: /\bprojects?\b|\bprojek\b/iu, arabic: "مشروع", kind: "project" },
	{ latin: /\bpresentations?\b|\bpembentangan\b/iu, kind: "presentation" },
	{ latin: /\blabs?\b|\bamali\b/iu, kind: "lab" },
	{ latin: /\b(?:finals?|midterms?|exams?|examinations?)\b|\bpeperiksaan\b/iu, arabic: "امتحان", kind: "exam" },
	{ latin: /\bquiz(?:zes)?\b|\bkuiz\b/iu, arabic: "اختبار", kind: "quiz" },
	{ latin: /\btests?\b|\bujian\b/iu, kind: "quiz" },
	{ latin: /\bassignments?\b|\btugasan\b/iu, arabic: "واجب", kind: "assignment" },
	{ latin: /\btutorials?\b/iu, kind: null },
];

const READ_START = /^(?:[-*•▪●◦]\s*)?(?:read|reading|baca|membaca)\b/iu;
const PAGE_REFERENCE = /\b(?:pp?\.?|pages?|hlm\.?|halaman)\s*\d{1,4}/iu;
const WEEK_REFERENCE = /\b(?:week|minggu)\s*(\d{1,2})\b/iu;
const ARABIC_WEEK_REFERENCE = /(?:الاسبوع|اسبوع)\s*(\d{1,2})/u;

// ---------------------------------------------------------------------------
// Calendar arithmetic (UTC parts only — never a host-zone parse)
// ---------------------------------------------------------------------------

interface CalendarDate {
	year: number;
	month: number;
	day: number;
}

function isLeapYear(year: number): boolean {
	return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
	if (month === 2) return isLeapYear(year) ? 29 : 28;
	if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
	return 31;
}

function addDays(date: CalendarDate, days: number): CalendarDate {
	const stamp = Date.UTC(date.year, date.month - 1, date.day) + days * 86_400_000;
	const next = new Date(stamp);
	return {
		year: next.getUTCFullYear(),
		month: next.getUTCMonth() + 1,
		day: next.getUTCDate(),
	};
}

/** Local 00:00 of a calendar date, as the stored ISO instant. */
function localMidnight(date: CalendarDate, timeZone: string): string {
	return instantAt(timeZone, date, { hour: 0, minute: 0, second: 0 }).toISOString();
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

interface DateHit {
	start: number;
	end: number;
	date: CalendarDate;
}

const SLASH_DATE = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/gu;
const DAY_MONTH_YEAR = new RegExp(`\\b(\\d{1,2})\\s+(${MONTH_ALT})\\b(?:\\s*,?\\s*(\\d{4})\\b)?`, "giu");
const MONTH_DAY_YEAR = new RegExp(`\\b(${MONTH_ALT})\\s+(\\d{1,2})\\b(?:\\s*,?\\s*(\\d{4})\\b)?`, "giu");

function validDate(date: CalendarDate): boolean {
	if (!Number.isInteger(date.year) || date.year < 1900 || date.year > 2200) return false;
	if (!Number.isInteger(date.month) || date.month < 1 || date.month > 12) return false;
	if (!Number.isInteger(date.day) || date.day < 1) return false;
	return date.day <= daysInMonth(date.year, date.month);
}

function pushHit(hits: DateHit[], hit: DateHit): void {
	if (validDate(hit.date)) hits.push(hit);
}

/** Every date the scan mentions, in reading order, overlaps removed. */
function findDates(scan: string, referenceYear: number): DateHit[] {
	const hits: DateHit[] = [];
	for (const match of scan.matchAll(SLASH_DATE)) {
		const start = match.index ?? 0;
		const month = Number(match[2]);
		const year = match[3] === undefined ? referenceYear : Number(match[3]);
		pushHit(hits, {
			start,
			end: start + match[0].length,
			date: { year, month, day: Number(match[1]) },
		});
	}
	for (const match of scan.matchAll(DAY_MONTH_YEAR)) {
		const start = match.index ?? 0;
		const month = MONTHS.get((match[2] ?? "").toLowerCase());
		if (month === undefined) continue;
		pushHit(hits, {
			start,
			end: start + match[0].length,
			date: {
				year: match[3] === undefined ? referenceYear : Number(match[3]),
				month,
				day: Number(match[1]),
			},
		});
	}
	for (const match of scan.matchAll(MONTH_DAY_YEAR)) {
		const start = match.index ?? 0;
		const month = MONTHS.get((match[1] ?? "").toLowerCase());
		if (month === undefined) continue;
		pushHit(hits, {
			start,
			end: start + match[0].length,
			date: {
				year: match[3] === undefined ? referenceYear : Number(match[3]),
				month,
				day: Number(match[2]),
			},
		});
	}
	hits.sort((a, b) => a.start - b.start || b.end - a.end);
	const kept: DateHit[] = [];
	for (const hit of hits) {
		if (kept.some((other) => hit.start < other.end && other.start < hit.end)) continue;
		kept.push(hit);
	}
	return kept;
}

/** A "due by/on/before" marker makes the date after it the due date. */
const DUE_MARKER = /\b(?:due|deadline|by|before|tarikh|akhir|sebelum)\b/giu;

/**
 * Pick the line's due date. With two dates, a due marker decides; otherwise
 * the LATEST date wins (a syllabus usually states the release date first and
 * the due date second). Returns the hit, so its span can leave the title.
 */
function dueDateOf(hits: readonly DateHit[], scan: string): DateHit | null {
	if (hits.length === 0) return null;
	const [first, ...rest] = hits;
	if (first === undefined) return null;
	if (rest.length === 0) return first;
	const markers = [...scan.matchAll(DUE_MARKER)].map((match) => match.index ?? 0);
	const afterMarker = hits.find((hit) => markers.some((at) => hit.start > at));
	if (afterMarker !== undefined) return afterMarker;
	return rest.reduce((latest, hit) =>
		hit.date.year > latest.date.year ||
		(hit.date.year === latest.date.year && hit.date.month > latest.date.month) ||
		(hit.date.year === latest.date.year &&
			hit.date.month === latest.date.month &&
			hit.date.day > latest.date.day)
			? hit
			: latest,
	);
}

// ---------------------------------------------------------------------------
// Weights and marks
// ---------------------------------------------------------------------------

interface ScanSpans {
	weightPct: number | null;
	maxScore: number | null;
	spans: { start: number; end: number }[];
}

const PERCENT = /\b(\d{1,3}(?:\.\d+)?)\s*%/gu;
const WEIGHT_WORD = /\bweight\s*[:=]?\s*(\d{1,3}(?:\.\d+)?)\b/giu;
const MARKS = /\b(\d{1,4}(?:\.\d+)?)\s*(?:marks?|markah)\b/giu;

function findWeights(scan: string): ScanSpans {
	const spans: { start: number; end: number }[] = [];
	let weightPct: number | null = null;
	let maxScore: number | null = null;

	for (const match of scan.matchAll(PERCENT)) {
		const value = Number(match[1]);
		const start = match.index ?? 0;
		spans.push({ start, end: start + match[0].length });
		if (weightPct === null && value >= 0 && value <= 100) weightPct = value;
	}
	for (const match of scan.matchAll(WEIGHT_WORD)) {
		const value = Number(match[1]);
		const start = match.index ?? 0;
		spans.push({ start, end: start + match[0].length });
		if (weightPct === null && value >= 0 && value <= 100) weightPct = value;
	}
	for (const match of scan.matchAll(MARKS)) {
		const value = Number(match[1]);
		const start = match.index ?? 0;
		// Include the wrapping parentheses in the span when they are right there.
		let spanStart = start;
		let spanEnd = start + match[0].length;
		if (spanStart > 0 && scan.charAt(spanStart - 1) === "(") spanStart -= 1;
		if (scan.charAt(spanEnd) === ")") spanEnd += 1;
		spans.push({ start: spanStart, end: spanEnd });
		if (maxScore === null && Number.isFinite(value) && value > 0) maxScore = value;
	}
	return { weightPct, maxScore, spans };
}

// ---------------------------------------------------------------------------
// Title
// ---------------------------------------------------------------------------

/** A table cell that carries DATA, not prose: a bare date/week/weight. */
function isDataCell(cell: string): boolean {
	const scan = normalizeForSearch(cell).trim();
	if (scan === "") return true;
	if (/^\d{1,2}\/\d{1,2}(?:\/\d{4})?$/u.test(scan)) return true;
	if (/^\d{1,3}(?:\.\d+)?\s*%$/u.test(scan)) return true;
	if (/^(?:week|minggu|الاسبوع|اسبوع)\s*\d{1,2}$/iu.test(scan)) return true;
	if (/^\d{1,3}(?:\.\d+)?\s*(?:marks?|markah)$/u.test(scan)) return true;
	if (/^\(\s*\d{1,3}(?:\.\d+)?\s*(?:marks?|markah)\s*\)$/u.test(scan)) return true;
	return false;
}

/** Collapse the punctuation a removed date/weight leaves behind. */
function tidyTitle(value: string): string {
	let text = value;
	text = text.replace(/\(\s*(?:due|by|deadline|before|tarikh|akhir|sebelum)?\s*\)/giu, " ");
	text = text.replace(/\s+/gu, " ").trim();
	text = text.replace(/\s*([,;:])\s*/gu, "$1 ");
	text = text.replace(/(?:[,;:]\s*){2,}/gu, ", ");
	text = text.replace(/\s*[—–-]\s*(?:[—–-]\s*)+/gu, " — ");
	// A removed date leaves its marker word behind ("... — due").
	text = text.replace(/\b(?:due|by|before|deadline|tarikh|akhir|sebelum)\s*$/iu, " ");
	text = text.replace(/^[\s,;:—–|·-]+/gu, "").replace(/[\s,;:—–|·-]+$/gu, "");
	return text.replace(/\s+/gu, " ").trim();
}

function removeRanges(text: string, ranges: readonly { start: number; end: number }[]): string {
	if (ranges.length === 0) return text;
	const sorted = [...ranges].sort((a, b) => a.start - b.start);
	let out = "";
	let cursor = 0;
	for (const range of sorted) {
		if (range.start < cursor) continue;
		out += text.slice(cursor, range.start);
		cursor = range.end;
	}
	return out + text.slice(cursor);
}

/** A generic ASCII fallback for titles whose scan changed length (harakat). */
function removeAsciiData(text: string): string {
	return text
		.replace(SLASH_DATE, " ")
		.replace(DAY_MONTH_YEAR, " ")
		.replace(MONTH_DAY_YEAR, " ")
		.replace(PERCENT, " ")
		.replace(WEIGHT_WORD, " ")
		.replace(MARKS, " ");
}

/**
 * The human title: pipe/tab table rows drop their data cells; a prose line
 * loses the dates, the week prefix and the weight it already carries in its
 * own columns. Falls back to the source line when the cleanup leaves nothing.
 */
function titleOf(
	line: string,
	scan: string,
	dateHits: readonly DateHit[],
	weights: ScanSpans,
	weekSpan: { start: number; end: number } | null,
): string {
	const cells = line.split(/\t|\s*\|\s*/u);
	if (cells.length > 1) {
		const kept = cells.map((cell) => cell.trim()).filter((cell) => cell !== "" && !isDataCell(cell));
		const joined = tidyTitle(kept.join(" · "));
		if (joined !== "") return joined;
	}

	const spans = [
		...dateHits.map((hit) => ({ start: hit.start, end: hit.end })),
		...weights.spans,
		...(weekSpan === null ? [] : [weekSpan]),
	];
	const stripped =
		line.length === scan.length ? removeRanges(line, spans) : removeAsciiData(line);
	const title = tidyTitle(stripped.replace(/^\s*(?:[-*•▪●◦]|\d{1,2}[.)])\s*/u, ""));
	if (title !== "") return title;
	// Nothing but data was on the line: drop what can be dropped and keep the
	// rest, then fall back to the source line rather than inventing a title.
	const cleaned = tidyTitle(removeAsciiData(line));
	if (cleaned !== "") return cleaned;
	return tidyTitle(line);
}

// ---------------------------------------------------------------------------
// The extractor
// ---------------------------------------------------------------------------

function assessmentOf(scan: string): PlanAssessmentKind | null | undefined {
	for (const word of ASSESSMENT_WORDS) {
		if (word.latin !== undefined && word.latin.test(scan)) return word.kind;
		if (word.arabic !== undefined && scan.includes(word.arabic)) return word.kind;
	}
	return undefined;
}

/** One line → zero or one item. Exported for the UI's re-run/tests? No:
 *  only `extractPlan` is the contract. */
function itemFromLine(
	line: string,
	anchor: string,
	reference: CalendarDate,
	timeZone: string,
): PlanItem | null {
	const scan = normalizeForSearch(line);
	if (scan.trim() === "") return null;

	const dates = findDates(scan, reference.year);
	const weights = findWeights(scan);
	const weekMatch = WEEK_REFERENCE.exec(scan) ?? ARABIC_WEEK_REFERENCE.exec(scan);
	const week = weekMatch === null ? null : Number(weekMatch[1]);
	const weekSpan =
		weekMatch === null
			? null
			: { start: weekMatch.index ?? 0, end: (weekMatch.index ?? 0) + weekMatch[0].length };

	const dueHit = dueDateOf(dates, scan);
	let dueAt: string | null = null;
	if (dueHit !== null) dueAt = localMidnight(dueHit.date, timeZone);
	else if (week !== null && week >= 1 && week <= 20) {
		dueAt = localMidnight(addDays(reference, (week - 1) * 7), timeZone);
	}

	const assessment = assessmentOf(scan);
	let kind: PlanItemKind;
	if (assessment !== undefined) kind = "assessment";
	else if (READ_START.test(scan) || PAGE_REFERENCE.test(scan)) kind = "reading";
	else if (dueAt !== null) kind = "task";
	else return null;

	const title = titleOf(line, scan, dates, weights, weekSpan);
	if (title === "") return null;

	// Low when the rules had to leave a field out that a human should check:
	// no date at all, or an assessment with no weight and no maximum score.
	const confidence: PlanConfidence =
		dueAt !== null && (kind !== "assessment" || weights.weightPct !== null || weights.maxScore !== null)
			? "high"
			: "low";

	return {
		kind,
		title,
		dueAt,
		week,
		weightPct: weights.weightPct,
		maxScore: weights.maxScore,
		assessmentKind: kind === "assessment" ? (assessment ?? null) : null,
		sourceAnchor: anchor,
		confidence,
	};
}

/**
 * Every line of every segment that reads as a plan row, in reading order.
 * The `label` is accepted for provenance but the anchor is what the preview
 * pins; nothing here depends on it.
 */
export function extractPlan(
	segments: readonly PlanSegment[],
	opts: ExtractPlanOptions,
): PlanItem[] {
	const reference = zonedDate(opts.now, opts.timeZone);
	const items: PlanItem[] = [];
	for (const segment of segments) {
		for (const rawLine of segment.text.split(/\r?\n/u)) {
			const line = rawLine.trim();
			if (line === "") continue;
			const item = itemFromLine(line, segment.anchor, reference, opts.timeZone);
			if (item !== null) items.push(item);
		}
	}
	return items;
}
