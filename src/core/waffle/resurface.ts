/**
 * Waffle core — resurfacing selection (segment 16, design §8.3 RESURFACED).
 *
 * On Mondays and Thursdays Today offers three old entries: the things the
 * owner solved and forgot. The selection is PURE and deterministic — the
 * caller supplies the clock, the candidate pool (at most 200 rows from the
 * server) and the ids it recently showed — so the same input always yields
 * the same three entries. No `Math.random`, no ambient clock, no IO.
 *
 * Ranking, in one pass:
 *
 *   1. an entry older than 30 days whose words overlap this week's task
 *      titles (token overlap, stop-worded) — more overlap first;
 *   2. an entry older than 30 days that carries a `why` (the owner wrote
 *      down what they liked about it);
 *   3. any other entry older than 30 days (the log is a memory, not a feed).
 *
 * Ties break on the entry id, never on array order. Entries younger than
 * 30 days are not memories yet and are never picked; an entry shown in the
 * last 14 days (`recentlyShown`) is never picked again inside that window.
 *
 * The copy tone lives with the card: no age counts, no "you have not
 * touched this", no nudging.
 */

import type { Entry } from "./types.ts";

/** An entry must be at least this old to resurface (design: "old entries"). */
export const RESURFACE_MIN_AGE_DAYS = 30;

/** The never-twice window (brief 16.2: "within 14 days"). */
export const RESURFACE_WINDOW_DAYS = 14;

/** The default number of rows Today renders. */
export const RESURFACE_COUNT = 3;

const DAY_MS = 86_400_000;

/**
 * English stop words. Deliberately small: the overlap only has to be a
 * meaningful signal, and a long list would need maintaining. Tokens shorter
 * than two characters are dropped by `resurfaceTokens`.
 */
const STOP_WORDS: ReadonlySet<string> = new Set([
	"a", "about", "after", "again", "all", "am", "an", "and", "any", "are", "as", "at",
	"be", "because", "been", "before", "being", "but", "by", "can", "could", "did", "do",
	"does", "doing", "down", "for", "from", "had", "has", "have", "he", "her", "here",
	"him", "his", "how", "i", "if", "in", "into", "is", "it", "its", "just", "me", "more",
	"most", "my", "no", "not", "now", "of", "off", "on", "once", "only", "or", "other",
	"our", "out", "over", "own", "she", "should", "so", "some", "than", "that", "the",
	"their", "them", "then", "there", "these", "they", "this", "those", "through", "to",
	"too", "under", "until", "up", "us", "very", "was", "we", "were", "what", "when",
	"where", "which", "while", "who", "why", "will", "with", "would", "you", "your",
]);

/** The meaningful words of a piece of text: lowercased, punctuation-split,
 *  stop-worded. Numbers survive (`MATH201` is one token). */
export function resurfaceTokens(text: string): string[] {
	const tokens: string[] = [];
	for (const token of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
		if (token.length < 2) continue;
		if (STOP_WORDS.has(token)) continue;
		tokens.push(token);
	}
	return tokens;
}

/** One row of the client's "recently shown" log. */
export interface ResurfaceShown {
	id: string;
	/** ISO-8601 UTC, when the entry was rendered. */
	at: string;
}

export interface ResurfaceInput {
	/** The server's cheap candidate pool: old entries only, at most 200. */
	candidates: readonly Entry[];
	/** This week's task titles, joined with a space (the overlap signal). */
	thisWeekText: string;
	/** The injected clock. */
	now: Date;
	/** Ids shown within the 14-day window (see `recentResurfacedIds`). */
	recentlyShown: readonly string[];
	/** How many rows Today renders; 3 unless a test says otherwise. */
	count?: number;
}

/** Tier 1 is overlap, tier 2 is a `why`, tier 3 is the rest of the log;
 *  the numeric gap keeps the tiers unambiguous while still letting more
 *  overlap win inside tier 1. */
const TIER_OVERLAP = 2_000;
const TIER_WHY = 1_000;
const TIER_LOG = 0;

interface Scored {
	entry: Entry;
	score: number;
}

function ageDays(createdAt: string, now: Date): number | null {
	const created = Date.parse(createdAt);
	if (Number.isNaN(created)) return null;
	return (now.getTime() - created) / DAY_MS;
}

/**
 * Pick the resurfaced entries. `count` (default 3) rows, oldest-memory rules
 * above; an empty result is a legitimate answer (a young log, or everything
 * shown recently).
 */
export function pickResurfaced(input: ResurfaceInput): Entry[] {
	const count = Math.max(0, Math.trunc(input.count ?? RESURFACE_COUNT));
	const thisWeek = new Set(resurfaceTokens(input.thisWeekText));
	const shown = new Set(input.recentlyShown);
	const seen = new Set<string>();
	const scored: Scored[] = [];

	for (const entry of input.candidates) {
		if (seen.has(entry.id)) continue;
		seen.add(entry.id);
		if (entry.archivedAt !== null) continue;
		if (shown.has(entry.id)) continue;
		const age = ageDays(entry.createdAt, input.now);
		if (age === null || age < RESURFACE_MIN_AGE_DAYS) continue;

		const words = new Set(
			resurfaceTokens(`${entry.title} ${entry.body} ${entry.why ?? ""}`),
		);
		let overlap = 0;
		for (const token of words) if (thisWeek.has(token)) overlap += 1;

		const score =
			overlap > 0 ? TIER_OVERLAP + overlap : entry.why !== null && entry.why.trim() !== "" ? TIER_WHY : TIER_LOG;
		scored.push({ entry, score });
	}

	// Score first, then the id — deterministic for a given input and
	// independent of the order the server handed the candidates over in.
	scored.sort((a, b) => (b.score - a.score) || (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0));
	return scored.slice(0, count).map((row) => row.entry);
}

/**
 * The ids of the log shown inside the 14-day window, most recent log order,
 * deduplicated. A broken stamp is ignored (it can never hide an entry), and
 * a stamp in the future counts as recent rather than vanishing.
 */
export function recentResurfacedIds(
	log: readonly ResurfaceShown[],
	now: Date,
	windowDays = RESURFACE_WINDOW_DAYS,
): string[] {
	const cutoff = now.getTime() - windowDays * DAY_MS;
	const out: string[] = [];
	const seen = new Set<string>();
	for (const row of log) {
		if (typeof row.id !== "string" || row.id === "") continue;
		if (typeof row.at !== "string") continue;
		const at = Date.parse(row.at);
		if (Number.isNaN(at) || at < cutoff) continue;
		if (seen.has(row.id)) continue;
		seen.add(row.id);
		out.push(row.id);
	}
	return out;
}

/** True on the two resurfacing days (design §8.3: Mondays and Thursdays),
 *  read in the context timezone, never the host's. */
export function isResurfaceDay(now: Date, timeZone: string): boolean {
	const weekday = new Intl.DateTimeFormat("en-GB", {
		timeZone,
		weekday: "short",
	}).format(now);
	return weekday === "Mon" || weekday === "Thu";
}

/**
 * The ISO weekday (Monday = 1 … Sunday = 7) of `now` in `timeZone`, from
 * `Intl` parts — never the host's zone and never a locale-formatted string.
 * The server's weekly window and the card's day gate read the same calendar.
 */
export function isoWeekdayOf(now: Date, timeZone: string): number {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(now);
	let year = 0;
	let month = 0;
	let day = 0;
	for (const part of parts) {
		if (part.type === "year") year = Number(part.value);
		else if (part.type === "month") month = Number(part.value);
		else if (part.type === "day") day = Number(part.value);
	}
	if (year === 0 || month === 0 || day === 0) return 1;
	const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
	return weekday === 0 ? 7 : weekday;
}
