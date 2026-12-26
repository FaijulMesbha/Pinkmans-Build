/**
 * Waffle core — recurrence (design §8.2).
 *
 * The parser (segment 03, `nlp.ts`) turns "every mon,wed" and "every! 3 days"
 * into an RFC 5545 RRULE string; this module owns that subset: parsing it,
 * serialising it back, and expanding it into instants. There is no date
 * library and no host-local arithmetic — every local calendar decision is
 * taken from `Intl.DateTimeFormat` parts in the context timezone, and every
 * returned occurrence is a real UTC instant.
 *
 * Subset (deliberately small, matching what the parser emits):
 *   FREQ=HOURLY|DAILY|WEEKLY|MONTHLY|YEARLY
 *   INTERVAL=n
 *   BYDAY=MO,WE / 2TU / +1MO / -1FR
 *   BYMONTHDAY=15,-1
 *   BYMONTH=1,6
 *   COUNT=n / UNTIL=YYYYMMDD (never both)
 *
 * `every!` is not an RRULE: it is `recurrenceMode = "completion"` in the task
 * row. The expander takes the mode as an argument (segment brief 04.3).
 */

export interface RRule {
	freq: "HOURLY" | "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
	interval: number;
	byDay?: { ordinal?: number; weekday: number }[];
	byMonthDay?: number[];
	byMonth?: number[];
	count?: number;
	until?: string;
}

const FREQUENCIES: readonly RRule["freq"][] = ["HOURLY", "DAILY", "WEEKLY", "MONTHLY", "YEARLY"];

/** Monday = 1 … Sunday = 7 (the brief's numbering, and `Intl`'s ISO weekdays). */
const WEEKDAY_CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;

function weekdayNumber(code: string): number | null {
	const index = WEEKDAY_CODES.indexOf(code as (typeof WEEKDAY_CODES)[number]);
	return index === -1 ? null : index + 1;
}

function weekdayCode(weekday: number): string {
	const code = WEEKDAY_CODES[weekday - 1];
	if (code === undefined) throw new Error(`Invalid weekday: ${weekday}`);
	return code;
}

// ---------------------------------------------------------------------------
// Calendar arithmetic — pure, on UTC fields only
// ---------------------------------------------------------------------------

interface LocalDate {
	year: number;
	month: number;
	day: number;
}

interface LocalTime {
	hour: number;
	minute: number;
	second: number;
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** The number of days in `month` (1–12) of `year`. */
function daysInMonth(year: number, month: number): number {
	return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addDays(date: LocalDate, days: number): LocalDate {
	const at = new Date(Date.UTC(date.year, date.month - 1, date.day) + days * DAY_MS);
	return { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1, day: at.getUTCDate() };
}

/** Calendar months, clamped to the target month's length (31 Jan + 1 = 28 Feb). */
function addMonthsClamped(date: LocalDate, months: number): LocalDate {
	const index = date.year * 12 + (date.month - 1) + months;
	const year = Math.floor(index / 12);
	const month = (index % 12) + 1;
	return { year, month, day: Math.min(date.day, daysInMonth(year, month)) };
}

/** Monday = 1 … Sunday = 7, from the calendar fields alone. */
function dayOfWeek(date: LocalDate): number {
	return ((new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay() + 6) % 7) + 1;
}

function mondayOf(date: LocalDate): LocalDate {
	return addDays(date, -(dayOfWeek(date) - 1));
}

function compareDates(a: LocalDate, b: LocalDate): number {
	if (a.year !== b.year) return a.year - b.year;
	if (a.month !== b.month) return a.month - b.month;
	return a.day - b.day;
}

function isoLocalDate(date: LocalDate): string {
	const year = String(date.year).padStart(4, "0");
	const month = String(date.month).padStart(2, "0");
	const day = String(date.day).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

function parseLocalDate(value: string): LocalDate {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (match === null) throw new Error(`Invalid date: ${value}`);
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
		throw new Error(`Invalid date: ${value}`);
	}
	return { year, month, day };
}

// ---------------------------------------------------------------------------
// Timezone bridge — Intl parts in, UTC instants out (shared with
// reminder-time.ts, which is the only other consumer of this file)
// ---------------------------------------------------------------------------

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
	let formatter = formatters.get(timeZone);
	if (formatter === undefined) {
		formatter = new Intl.DateTimeFormat("en-US", {
			timeZone,
			hourCycle: "h23",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		});
		formatters.set(timeZone, formatter);
	}
	return formatter;
}

interface ZonedClock extends LocalDate {
	hour: number;
	minute: number;
	second: number;
}

/** The wall-clock reading of `instant` in `timeZone`. */
export function zonedClock(instant: Date, timeZone: string): ZonedClock {
	let year = 0;
	let month = 0;
	let day = 0;
	let hour = 0;
	let minute = 0;
	let second = 0;
	for (const part of formatterFor(timeZone).formatToParts(instant)) {
		switch (part.type) {
			case "year":
				year = Number(part.value);
				break;
			case "month":
				month = Number(part.value);
				break;
			case "day":
				day = Number(part.value);
				break;
			case "hour":
				hour = Number(part.value);
				break;
			case "minute":
				minute = Number(part.value);
				break;
			case "second":
				second = Number(part.value);
				break;
			default:
				break;
		}
	}
	return { year, month, day, hour, minute, second };
}

/** The local calendar date of `instant` in `timeZone`. */
export function zonedDate(instant: Date, timeZone: string): LocalDate {
	const clock = zonedClock(instant, timeZone);
	return { year: clock.year, month: clock.month, day: clock.day };
}

/**
 * The UTC instant of a wall-clock time in `timeZone`. The offset is read from
 * the candidate instant and corrected, never assumed — no `Date.parse` of a
 * local string and no host-zone arithmetic.
 */
export function instantAt(timeZone: string, date: LocalDate, time: LocalTime): Date {
	const wall = Date.UTC(date.year, date.month - 1, date.day, time.hour, time.minute, time.second, 0);
	let stamp = wall;
	for (let attempt = 0; attempt < 4; attempt += 1) {
		const clock = zonedClock(new Date(stamp), timeZone);
		const seen = Date.UTC(
			clock.year,
			clock.month - 1,
			clock.day,
			clock.hour,
			clock.minute,
			clock.second,
			0,
		);
		const correction = wall - seen;
		if (correction === 0) break;
		stamp += correction;
	}
	return new Date(stamp);
}

/** An ISO-8601 instant name (`Z` or `±HH:MM`); never a bare local string. */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})$/;
const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parse a stored time value. `YYYY-MM-DD` is a *local* date and becomes local
 * midnight in `timeZone`; anything with a time must carry `Z` or an offset,
 * so the host zone can never leak in. Throws on anything else.
 */
export function parseInstant(value: string, timeZone: string): Date {
	if (LOCAL_DATE.test(value)) {
		return instantAt(timeZone, parseLocalDate(value), { hour: 0, minute: 0, second: 0 });
	}
	if (!ISO_INSTANT.test(value)) throw new Error(`Invalid instant: ${value}`);
	const instant = new Date(value);
	if (Number.isNaN(instant.getTime())) throw new Error(`Invalid instant: ${value}`);
	return instant;
}

/** `parseInstant` without the throw — reminder rows may hold a bad value. */
export function tryParseInstant(value: string, timeZone: string): Date | null {
	try {
		return parseInstant(value, timeZone);
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------------------
// Parsing and serialising the subset
// ---------------------------------------------------------------------------

function positiveInteger(value: string, part: string): number {
	if (!/^\+?\d+$/.test(value)) throw new Error(`Malformed ${part}: ${value}`);
	const number = Number(value);
	if (!Number.isSafeInteger(number) || number < 1) throw new Error(`Malformed ${part}: ${value}`);
	return number;
}

function parseByDay(value: string): { ordinal?: number; weekday: number }[] {
	const entries = value.split(",");
	const out: { ordinal?: number; weekday: number }[] = [];
	for (const entry of entries) {
		const match = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/i.exec(entry.trim());
		if (match === null) throw new Error(`Malformed BYDAY: ${value}`);
		const weekday = weekdayNumber(match[2]!.toUpperCase());
		if (weekday === null) throw new Error(`Malformed BYDAY: ${value}`);
		const raw = match[1];
		if (raw === undefined) {
			out.push({ weekday });
			continue;
		}
		const ordinal = Number(raw);
		if (!Number.isInteger(ordinal) || ordinal === 0 || Math.abs(ordinal) > 5) {
			throw new Error(`Malformed BYDAY: ${value}`);
		}
		out.push({ ordinal, weekday });
	}
	return out;
}

function parseMonthDay(value: string): number[] {
	const out: number[] = [];
	for (const piece of value.split(",")) {
		if (!/^[+-]?\d{1,2}$/.test(piece.trim())) throw new Error(`Malformed BYMONTHDAY: ${value}`);
		const day = Number(piece);
		if (!Number.isInteger(day) || day === 0 || day < -31 || day > 31) {
			throw new Error(`Malformed BYMONTHDAY: ${value}`);
		}
		out.push(day);
	}
	return out;
}

function parseMonth(value: string): number[] {
	const out: number[] = [];
	for (const piece of value.split(",")) {
		if (!/^\d{1,2}$/.test(piece.trim())) throw new Error(`Malformed BYMONTH: ${value}`);
		const month = Number(piece);
		if (!Number.isInteger(month) || month < 1 || month > 12) {
			throw new Error(`Malformed BYMONTH: ${value}`);
		}
		out.push(month);
	}
	return out;
}

/** `20261231` / `2026-12-31` → `2026-12-31`; anything else is malformed. */
function parseUntil(value: string): string {
	const basic = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
	const dashed = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	const match = basic ?? dashed;
	if (match === null) throw new Error(`Malformed UNTIL: ${value}`);
	return isoLocalDate(parseLocalDate(`${match[1]}-${match[2]}-${match[3]}`));
}

/** Parse the supported RFC 5545 subset. Every unknown or malformed part throws. */
export function parseRule(rule: string): RRule {
	if (typeof rule !== "string" || rule.trim() === "") throw new Error("Empty recurrence rule");
	const seen = new Set<string>();
	let freq: RRule["freq"] | null = null;
	let interval = 1;
	let byDay: { ordinal?: number; weekday: number }[] | undefined;
	let byMonthDay: number[] | undefined;
	let byMonth: number[] | undefined;
	let count: number | undefined;
	let until: string | undefined;

	for (const part of rule.trim().split(";")) {
		const separator = part.indexOf("=");
		if (separator <= 0) throw new Error(`Malformed RRULE part: ${part}`);
		const key = part.slice(0, separator).trim().toUpperCase();
		const value = part.slice(separator + 1).trim();
		if (value === "") throw new Error(`Empty RRULE part: ${key}`);
		if (seen.has(key)) throw new Error(`Duplicate RRULE part: ${key}`);
		seen.add(key);
		switch (key) {
			case "FREQ": {
				const upper = value.toUpperCase();
				if (!FREQUENCIES.includes(upper as RRule["freq"])) {
					throw new Error(`Unsupported RRULE frequency: ${value}`);
				}
				freq = upper as RRule["freq"];
				break;
			}
			case "INTERVAL":
				interval = positiveInteger(value, "INTERVAL");
				break;
			case "BYDAY":
				byDay = parseByDay(value);
				break;
			case "BYMONTHDAY":
				byMonthDay = parseMonthDay(value);
				break;
			case "BYMONTH":
				byMonth = parseMonth(value);
				break;
			case "COUNT":
				count = positiveInteger(value, "COUNT");
				break;
			case "UNTIL":
				until = parseUntil(value);
				break;
			default:
				throw new Error(`Unknown RRULE part: ${key}`);
		}
	}

	if (freq === null) throw new Error("RRULE is missing FREQ");
	if (count !== undefined && until !== undefined) {
		throw new Error("RRULE cannot carry both COUNT and UNTIL");
	}

	const parsed: RRule = { freq, interval };
	if (byDay !== undefined) parsed.byDay = byDay;
	if (byMonthDay !== undefined) parsed.byMonthDay = byMonthDay;
	if (byMonth !== undefined) parsed.byMonth = byMonth;
	if (count !== undefined) parsed.count = count;
	if (until !== undefined) parsed.until = until;
	return parsed;
}

/** Serialise back to the canonical subset string (UNTIL in RFC basic form). */
export function serializeRule(r: RRule): string {
	if (!FREQUENCIES.includes(r.freq)) throw new Error(`Unsupported frequency: ${String(r.freq)}`);
	if (!Number.isSafeInteger(r.interval) || r.interval < 1) throw new Error("Invalid INTERVAL");
	const parts = [`FREQ=${r.freq}`];
	if (r.interval !== 1) parts.push(`INTERVAL=${r.interval}`);
	if (r.byDay !== undefined) {
		if (r.byDay.length === 0) throw new Error("Empty BYDAY");
		parts.push(
			`BYDAY=${r.byDay
				.map(({ ordinal, weekday }) => {
					if (ordinal !== undefined && (!Number.isInteger(ordinal) || ordinal === 0 || Math.abs(ordinal) > 5)) {
						throw new Error(`Invalid BYDAY ordinal: ${String(ordinal)}`);
					}
					return `${ordinal === undefined ? "" : ordinal}${weekdayCode(weekday)}`;
				})
				.join(",")}`,
		);
	}
	if (r.byMonthDay !== undefined) {
		if (r.byMonthDay.length === 0) throw new Error("Empty BYMONTHDAY");
		for (const day of r.byMonthDay) {
			if (!Number.isInteger(day) || day === 0 || day < -31 || day > 31) {
				throw new Error(`Invalid BYMONTHDAY: ${String(day)}`);
			}
		}
		parts.push(`BYMONTHDAY=${r.byMonthDay.join(",")}`);
	}
	if (r.byMonth !== undefined) {
		if (r.byMonth.length === 0) throw new Error("Empty BYMONTH");
		for (const month of r.byMonth) {
			if (!Number.isInteger(month) || month < 1 || month > 12) {
				throw new Error(`Invalid BYMONTH: ${String(month)}`);
			}
		}
		parts.push(`BYMONTH=${r.byMonth.join(",")}`);
	}
	if (r.count !== undefined && r.until !== undefined) {
		throw new Error("RRULE cannot carry both COUNT and UNTIL");
	}
	if (r.count !== undefined) {
		if (!Number.isSafeInteger(r.count) || r.count < 1) throw new Error("Invalid COUNT");
		parts.push(`COUNT=${r.count}`);
	}
	if (r.until !== undefined) parts.push(`UNTIL=${parseUntil(r.until).replaceAll("-", "")}`);
	return parts.join(";");
}

// ---------------------------------------------------------------------------
// Expansion
// ---------------------------------------------------------------------------

const MAX_PERIODS = 20_000;
const MAX_HOURLY_STEPS = 100_000;
const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 5_000;

interface Anchor {
	instant: Date;
	date: LocalDate;
	time: LocalTime;
}

function anchorFor(dtstart: string, timeZone: string): Anchor {
	const instant = parseInstant(dtstart, timeZone);
	const clock = zonedClock(instant, timeZone);
	return {
		instant,
		date: { year: clock.year, month: clock.month, day: clock.day },
		time: { hour: clock.hour, minute: clock.minute, second: clock.second },
	};
}

function matchesMonth(r: RRule, date: LocalDate): boolean {
	return r.byMonth === undefined || r.byMonth.includes(date.month);
}

function matchesMonthDay(r: RRule, date: LocalDate): boolean {
	if (r.byMonthDay === undefined) return true;
	const days = daysInMonth(date.year, date.month);
	return r.byMonthDay.some((day) => (day > 0 ? day : days + day + 1) === date.day);
}

/** For frequencies where BYDAY is a filter (DAILY), ordinals carry no meaning. */
function matchesWeekday(r: RRule, date: LocalDate): boolean {
	return r.byDay === undefined || r.byDay.some((day) => day.weekday === dayOfWeek(date));
}

function sortUniqueDates(dates: LocalDate[]): LocalDate[] {
	const sorted = [...dates].sort(compareDates);
	const out: LocalDate[] = [];
	for (const date of sorted) {
		const previous = out[out.length - 1];
		if (previous === undefined || compareDates(previous, date) !== 0) out.push(date);
	}
	return out;
}

/** Every day in `month` matched by a BYDAY entry, in calendar order. */
function byDayDatesInMonth(
	byDay: { ordinal?: number; weekday: number }[],
	year: number,
	month: number,
): LocalDate[] {
	const length = daysInMonth(year, month);
	const first = dayOfWeek({ year, month, day: 1 });
	const last = dayOfWeek({ year, month, day: length });
	const days: number[] = [];
	for (const { ordinal, weekday } of byDay) {
		if (ordinal === undefined) {
			for (let day = 1; day <= length; day += 1) {
				if (dayOfWeek({ year, month, day }) === weekday) days.push(day);
			}
			continue;
		}
		if (ordinal > 0) {
			const day = 1 + ((weekday - first + 7) % 7) + (ordinal - 1) * 7;
			if (day <= length) days.push(day);
		} else {
			const day = length - ((last - weekday + 7) % 7) + (ordinal + 1) * 7;
			if (day >= 1) days.push(day);
		}
	}
	return sortUniqueDates(days.map((day) => ({ year, month, day })));
}

/** The candidate local dates of one interval-period of a calendar frequency. */
function periodDates(r: RRule, anchor: LocalDate, period: number): LocalDate[] {
	switch (r.freq) {
		case "DAILY": {
			const date = addDays(anchor, period * r.interval);
			if (!matchesMonth(r, date) || !matchesMonthDay(r, date) || !matchesWeekday(r, date)) return [];
			return [date];
		}
		case "WEEKLY": {
			if (r.byDay !== undefined && r.byDay.length > 0) {
				const start = addDays(mondayOf(anchor), period * 7 * r.interval);
				const weekdays = [...new Set(r.byDay.map((day) => day.weekday))].sort((a, b) => a - b);
				return weekdays
					.map((weekday) => addDays(start, weekday - 1))
					.filter((date) => matchesMonth(r, date) && matchesMonthDay(r, date));
			}
			const date = addDays(anchor, period * 7 * r.interval);
			if (!matchesMonth(r, date) || !matchesMonthDay(r, date)) return [];
			return [date];
		}
		case "MONTHLY": {
			const index = anchor.year * 12 + (anchor.month - 1) + period * r.interval;
			const year = Math.floor(index / 12);
			const month = (index % 12) + 1;
			if (r.byMonth !== undefined && !r.byMonth.includes(month)) return [];
			const length = daysInMonth(year, month);
			if (r.byMonthDay !== undefined && r.byMonthDay.length > 0) {
				const days = r.byMonthDay
					.map((day) => (day > 0 ? day : length + day + 1))
					.filter((day) => day >= 1 && day <= length);
				return sortUniqueDates(days.map((day) => ({ year, month, day })));
			}
			if (r.byDay !== undefined && r.byDay.length > 0) {
				return byDayDatesInMonth(r.byDay, year, month);
			}
			return [{ year, month, day: Math.min(anchor.day, length) }];
		}
		case "YEARLY": {
			const year = anchor.year + period * r.interval;
			const months = r.byMonth === undefined || r.byMonth.length === 0 ? [anchor.month] : r.byMonth;
			const dates: LocalDate[] = [];
			for (const month of months) {
				const length = daysInMonth(year, month);
				if (r.byMonthDay !== undefined && r.byMonthDay.length > 0) {
					for (const raw of r.byMonthDay) {
						const day = raw > 0 ? raw : length + raw + 1;
						if (day >= 1 && day <= length) dates.push({ year, month, day });
					}
					continue;
				}
				if (r.byDay !== undefined && r.byDay.length > 0) {
					dates.push(...byDayDatesInMonth(r.byDay, year, month));
					continue;
				}
				// A 29 February anchor is skipped, never clamped to the 28th.
				if (anchor.day <= length) dates.push({ year, month, day: anchor.day });
			}
			return sortUniqueDates(dates);
		}
		case "HOURLY":
			return [];
	}
}

function sameLocalDate(a: Date, b: Date, timeZone: string): boolean {
	return compareDates(zonedDate(a, timeZone), zonedDate(b, timeZone)) === 0;
}

/**
 * Walk occurrences in ascending order from DTSTART. `COUNT` counts from
 * DTSTART (including occurrences before the requested window); `UNTIL` is
 * inclusive of the local day. `visit` returns false to stop.
 */
function walkOccurrences(
	r: RRule,
	anchor: Anchor,
	timeZone: string,
	to: Date | null,
	visit: (instant: Date) => boolean,
): void {
	const until = r.until === undefined ? null : parseLocalDate(r.until);
	let counted = 0;
	const deliver = (instant: Date): boolean => {
		if (instant.getTime() < anchor.instant.getTime()) return true;
		counted += 1;
		if (r.count !== undefined && counted > r.count) return false;
		return visit(instant);
	};

	if (r.freq === "HOURLY") {
		for (let step = 0; step < MAX_HOURLY_STEPS; step += 1) {
			const instant = new Date(anchor.instant.getTime() + step * r.interval * HOUR_MS);
			if (to !== null && instant.getTime() > to.getTime()) return;
			if (until !== null && compareDates(zonedDate(instant, timeZone), until) > 0) return;
			if (!deliver(instant)) return;
		}
		return;
	}

	for (let period = 0; period < MAX_PERIODS; period += 1) {
		for (const date of periodDates(r, anchor.date, period)) {
			if (until !== null && compareDates(date, until) > 0) return;
			const instant = instantAt(timeZone, date, anchor.time);
			if (to !== null && instant.getTime() > to.getTime()) return;
			if (!deliver(instant)) return;
		}
	}
}

/**
 * The first occurrence strictly after `after`, with no same-day rule. Recurring
 * reminders expand through this (segment brief 04.4); `nextOccurrence`'s fixed
 * mode adds the Todoist day rule on top.
 */
export function nextRuleOccurrence(
	rule: string,
	after: Date,
	opts: { dtstart: string; timeZone: string },
): Date | null {
	if (Number.isNaN(after.getTime())) throw new Error("Invalid `after` time");
	const r = parseRule(rule);
	const anchor = anchorFor(opts.dtstart, opts.timeZone);
	let found: Date | null = null;
	walkOccurrences(r, anchor, opts.timeZone, null, (instant) => {
		if (instant.getTime() <= after.getTime()) return true;
		found = instant;
		return false;
	});
	return found;
}

/** Completion mode: anchor on `completedAt`, never on the schedule. */
function completionNext(r: RRule, completedAt: Date, timeZone: string): Date | null {
	if (Number.isNaN(completedAt.getTime())) throw new Error("Invalid completion time");
	const clock = zonedClock(completedAt, timeZone);
	const date: LocalDate = { year: clock.year, month: clock.month, day: clock.day };
	const time: LocalTime = { hour: clock.hour, minute: clock.minute, second: clock.second };
	let candidate: Date | null = null;

	if (r.freq === "HOURLY") {
		candidate = new Date(completedAt.getTime() + r.interval * HOUR_MS);
	} else if (r.freq === "DAILY") {
		candidate = instantAt(timeZone, addDays(date, r.interval), time);
	} else if (r.freq === "WEEKLY") {
		const weekdays = r.byDay === undefined ? [] : [...new Set(r.byDay.map((day) => day.weekday))];
		if (weekdays.length > 0) {
			for (let offset = 1; offset <= 14 && candidate === null; offset += 1) {
				const day = addDays(date, offset);
				if (weekdays.includes(dayOfWeek(day))) candidate = instantAt(timeZone, day, time);
			}
		} else {
			candidate = instantAt(timeZone, addDays(date, 7 * r.interval), time);
		}
	} else {
		const months = r.freq === "YEARLY" ? 12 * r.interval : r.interval;
		const target = addMonthsClamped(date, months);
		if (r.byDay !== undefined && r.byDay.length > 0) {
			const days = byDayDatesInMonth(r.byDay, target.year, target.month);
			const first = days[0];
			if (first !== undefined) candidate = instantAt(timeZone, first, time);
		} else if (r.byMonthDay !== undefined && r.byMonthDay.length > 0) {
			const length = daysInMonth(target.year, target.month);
			const raw = r.byMonthDay[0]!;
			const day = Math.min(length, Math.max(1, raw > 0 ? raw : length + raw + 1));
			candidate = instantAt(timeZone, { year: target.year, month: target.month, day }, time);
		} else {
			candidate = instantAt(timeZone, target, time);
		}
	}

	if (candidate === null || candidate.getTime() <= completedAt.getTime()) return null;
	return candidate;
}

/**
 * The next occurrence of a rule. Fixed mode is the first occurrence strictly
 * after `after` **on a later local day** — "next schedule point after now; if
 * that is today, it is tomorrow" (segment brief 04.3, design §8.2). HOURLY
 * keeps the strict ordering only, because an hourly series must stay hourly.
 * Completion mode (`every!`) anchors on `completedAt`.
 */
export function nextOccurrence(
	rule: string,
	mode: "fixed" | "completion",
	after: Date,
	opts: { dtstart: string; timeZone: string; completedAt?: Date },
): Date | null {
	const r = parseRule(rule);
	if (mode === "completion") return completionNext(r, opts.completedAt ?? after, opts.timeZone);
	if (Number.isNaN(after.getTime())) throw new Error("Invalid `after` time");
	const anchor = anchorFor(opts.dtstart, opts.timeZone);
	let found: Date | null = null;
	walkOccurrences(r, anchor, opts.timeZone, null, (instant) => {
		if (instant.getTime() <= after.getTime()) return true;
		if (r.freq !== "HOURLY" && sameLocalDate(instant, after, opts.timeZone)) return true;
		found = instant;
		return false;
	});
	return found;
}

/** Occurrences in `[from, to]`, inclusive, deterministic and bounded. */
export function occurrences(
	rule: string,
	from: Date,
	to: Date,
	opts: { dtstart: string; timeZone: string; limit?: number },
): Date[] {
	const limit = Math.max(0, Math.min(MAX_LIMIT, Math.floor(opts.limit ?? DEFAULT_LIMIT)));
	if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new Error("Invalid window");
	if (limit === 0 || to.getTime() < from.getTime()) return [];
	const r = parseRule(rule);
	const anchor = anchorFor(opts.dtstart, opts.timeZone);
	const out: Date[] = [];
	walkOccurrences(r, anchor, opts.timeZone, to, (instant) => {
		if (instant.getTime() < from.getTime()) return true;
		out.push(instant);
		return out.length < limit;
	});
	return out;
}
