/**
 * WAFFLE CORE — the search query parser (segment 15, plan 15.1, design §8.7).
 *
 * ONE box, two modes: what the user types is either free text (keyword
 * search) or a described memory (meaning search). Operators narrow it:
 * `kind:`, `tag:`, `project:`, `due:<7d`, `due:>2026-11-01`, `before:`,
 * `after:` and quoted phrases. An unknown `key:value` is TEXT, never an
 * error — a note called "ratio 16:9" must stay findable by typing it.
 *
 * PURE: the clock is an argument (`now`); a default keeps the plan's
 * one-argument call shape for the route. Local calendar decisions go
 * through `./recurrence.ts` (Intl parts, never the host zone, never
 * `new Date("2026-11-05")`), so an operator means the same day on any host.
 *
 * `text` keeps a quoted phrase quoted: it is the FTS5 phrase the keyword
 * builder must honour, not a bag of words. `queryUnits()` is the one
 * tokenizer both the SQL builder and the snippet builder use.
 *
 * THE SEARCH FORM IS APPLIED HERE (segment 22, language addendum L1/L2):
 * `queryUnits` folds the text exactly as the index writer did, so the two
 * sides of the match always speak the same language. `parseQuery` leaves
 * `text` as typed — the display path and the operators keep their spelling;
 * only the units handed to FTS5/LIKE are folded.
 */

import { normalizeForSearch } from "./normalize.ts";
import { parseInstant } from "./recurrence.ts";

/** The one local zone (design §7.1) — repeated here because core modules
 *  may not reach the server constant. */
export const QUERY_TIME_ZONE = "Asia/Kuala_Lumpur";

/** The design §8.7 operators; every other `key:value` is plain text. */
const OPERATORS = new Set(["kind", "tag", "project", "due", "before", "after"]);

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/u;
const DAY_MS = 86_400_000;
/** `due:<7d` / `due:>30d` — a relative window from the injected clock. */
const RELATIVE_DAYS = /^([<>])(\d{1,3})d$/u;

export interface QueryFilters {
	/** Entry kind (`note`, `win`, …). */
	kind?: string;
	/** Tag id or name (entry or task tags). */
	tag?: string;
	/** Project id or name. */
	project?: string;
	/** ISO-8601 UTC instant; matches `due_at < dueBefore`. */
	dueBefore?: string;
	/** ISO-8601 UTC instant; matches `due_at >= dueAfter`. */
	dueAfter?: string;
}

export interface ParsedQuery {
	text: string;
	filters: QueryFilters;
}

/** One FTS unit: a word, or a quoted phrase that must match verbatim. */
export interface QueryUnit {
	term: string;
	phrase: boolean;
}

interface ScannedToken {
	/** The token with surrounding quotes removed. */
	value: string;
	/** The token as typed (quotes preserved) — what an unknown operator
	 *  falls back to as text. */
	raw: string;
	quoted: boolean;
}

/** Scan the query, keeping `"…"` spans intact (they may follow `tag:`). */
function scan(q: string): ScannedToken[] {
	const tokens: ScannedToken[] = [];
	const text = q.normalize("NFC");
	let index = 0;

	while (index < text.length) {
		while (index < text.length && /\s/u.test(text[index] ?? "")) index += 1;
		if (index >= text.length) break;

		let value = "";
		let raw = "";
		let quoted = false;
		while (index < text.length && !/\s/u.test(text[index] ?? "")) {
			const char = text[index] ?? "";
			if (char !== '"') {
				value += char;
				raw += char;
				index += 1;
				continue;
			}
			const close = text.indexOf('"', index + 1);
			const inner = close === -1 ? text.slice(index + 1) : text.slice(index + 1, close);
			value += inner;
			raw += `"${inner}"`;
			quoted = true;
			index = close === -1 ? text.length : close + 1;
		}
		if (value !== "") tokens.push({ value, raw, quoted });
	}
	return tokens;
}

/** Local midnight of a `YYYY-MM-DD`, as an ISO-8601 UTC instant. */
function localDayStart(day: string): Date | null {
	if (!DAY_KEY.test(day)) return null;
	try {
		return parseInstant(day, QUERY_TIME_ZONE);
	} catch {
		return null;
	}
}

/** Local midnight of the day AFTER `day` — an exclusive `after` bound. */
function nextLocalDayStart(day: string): Date | null {
	const start = localDayStart(day);
	if (start === null) return null;
	const [year, month, date] = day.split("-").map(Number) as [number, number, number];
	const shifted = new Date(Date.UTC(year, month - 1, date + 1));
	const key = `${String(shifted.getUTCFullYear()).padStart(4, "0")}-${String(
		shifted.getUTCMonth() + 1,
	).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
	return localDayStart(key);
}

interface DateBound {
	before?: string;
	after?: string;
}

/** Resolve one `due:` value: `<7d`, `>2026-11-01`. Null when invalid. */
function dueBound(value: string, now: Date): DateBound | null {
	const relative = RELATIVE_DAYS.exec(value);
	if (relative !== null) {
		const days = Number(relative[2]);
		const instant = new Date(now.getTime() + days * DAY_MS);
		if (Number.isNaN(instant.getTime())) return null;
		return relative[1] === "<" ? { before: instant.toISOString() } : { after: instant.toISOString() };
	}
	if (value.startsWith("<")) {
		const start = localDayStart(value.slice(1));
		return start === null ? null : { before: start.toISOString() };
	}
	if (value.startsWith(">")) {
		const next = nextLocalDayStart(value.slice(1));
		return next === null ? null : { after: next.toISOString() };
	}
	return null;
}

/**
 * Parse one query string. Known operators narrow `filters`; their arguments
 * are trimmed; an unrecognised or malformed operator falls back to text.
 * When an operator repeats, the last one wins (typing over your own filter).
 */
export function parseQuery(q: string, now: Date = new Date()): ParsedQuery {
	const filters: QueryFilters = {};
	const textParts: string[] = [];

	for (const token of scan(q)) {
		const colon = token.value.indexOf(":");
		const key = colon > 0 ? token.value.slice(0, colon).toLowerCase() : "";
		const value = colon > 0 ? token.value.slice(colon + 1).trim() : "";
		const known = colon > 0 && OPERATORS.has(key);

		if (known && value !== "") {
			if (key === "kind") {
				filters.kind = value;
				continue;
			}
			if (key === "tag") {
				filters.tag = value;
				continue;
			}
			if (key === "project") {
				filters.project = value;
				continue;
			}
			if (key === "due") {
				const bound = dueBound(value, now);
				if (bound !== null) {
					if (bound.before !== undefined) filters.dueBefore = bound.before;
					if (bound.after !== undefined) filters.dueAfter = bound.after;
					continue;
				}
			}
			if (key === "before" || key === "after") {
				const start = key === "before" ? localDayStart(value) : nextLocalDayStart(value);
				if (start !== null) {
					if (key === "before") filters.dueBefore = start.toISOString();
					else filters.dueAfter = start.toISOString();
					continue;
				}
			}
		}

		// Free text, or an unknown/malformed operator kept as text. A quoted
		// phrase keeps its quotes so the FTS builder can honour it.
		textParts.push(token.quoted ? `"${token.value}"` : token.raw);
	}

	return { text: textParts.join(" ").trim(), filters };
}

/**
 * Split query text into FTS units: every bare word is one unit, every quoted
 * phrase is one unit. Punctuation-only text yields [].
 */
function tokenize(text: string, fold: boolean): QueryUnit[] {
	const units: QueryUnit[] = [];
	const pattern = /"([^"]*)"|[\p{L}\p{N}\p{M}]+/gu;
	const source = fold ? normalizeForSearch(text) : text.normalize("NFC");
	for (const match of source.matchAll(pattern)) {
		const phrase = match[1];
		if (phrase !== undefined) {
			const term = phrase.trim();
			if (term !== "") units.push({ term, phrase: true });
			continue;
		}
		units.push({ term: match[0], phrase: false });
	}
	return units;
}

/** The units the keyword index is matched with (the search form applied). */
export function queryUnits(text: string): QueryUnit[] {
	// The index writer's fold, applied to the user's words before FTS5
	// escaping: `كتاب` and `كِتَابٌ` become the same phrase (task 22.2).
	return tokenize(text, true);
}

/**
 * The user's words AS TYPED (quotes removed, no search fold).
 *
 * The MEANING path embeds this, not the search form: stored passages are
 * display text, and an Arabic query keeps its harakat only here (segment 22
 * only folds what FTS5 matches).
 */
export function queryDisplayText(text: string): string {
	return tokenize(text, false)
		.map((unit) => unit.term)
		.join(" ")
		.trim();
}

/** The plain words of a query (quotes removed, search form applied) — the
 *  snippet's needles and the `LIKE` fallback's subject. */
export function queryPlainText(text: string): string {
	return queryUnits(text)
		.map((unit) => unit.term)
		.join(" ")
		.trim();
}

/** True when the whole plain query is shorter than 3 characters, which is
 *  the design §7.3 trigger for the substring (`LIKE '%q%'`) fallback. */
export function isShortQuery(text: string): boolean {
	const plain = queryPlainText(text);
	if (plain === "") return false;
	return Array.from(plain).length < 3;
}
