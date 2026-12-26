/**
 * Waffle core — natural-language capture parsing (design §8.1, §8.4 C4).
 *
 * One parser feeds the capture box, Quick Add and the API. It is pure and
 * fully injected: the clock (`ctx.now`) and the timezone (`ctx.timeZone`)
 * are arguments, never the host's. A phrase is scanned left to right, the
 * longest match at each position wins, and the matched spans are removed
 * from the title — they are returned as tokens so the client can highlight
 * them. Nothing here expands a recurrence; segment 04 owns that.
 *
 * Local calendar decisions are made from `Intl.DateTimeFormat` parts and
 * converted back to UTC instants by the same parts, so a host set to another
 * zone cannot change a result. `12/11` is day-first (the owner's locale).
 *
 * The module is deliberately free of a single giant regex: each vocabulary
 * entry has its own anchored matcher, which is what keeps `C#`, `user@host`
 * and `#1 priority` safe.
 */

import type { EntryKind } from "./types.ts";

// ---------------------------------------------------------------------------
// Public types (contracts for segments 05, 06, 10)
// ---------------------------------------------------------------------------

export interface ParseContext {
	now: Date;
	timeZone: string;
	projects: { id: string; name: string }[];
	labels: { id: string; name: string }[];
	smartDates: boolean;
}

export interface ParsedToken {
	kind: "date" | "time" | "recurrence" | "priority" | "project" | "label";
	/** Offset into the original string, inclusive. */
	start: number;
	/** Offset into the original string, exclusive. */
	end: number;
	/** Date: `YYYY-MM-DD` local; time: `HH:MM`; recurrence: the RRULE;
	 *  priority: `1`–`4`; project/label: the record id. */
	value: string;
}

export interface ParsedCapture {
	title: string;
	kind: EntryKind;
	dueAt: string | null;
	dueHasTime: boolean;
	recurrenceRule: string | null;
	recurrenceMode: "fixed" | "completion" | null;
	priority: 1 | 2 | 3 | 4;
	projectId: string | null;
	labelIds: string[];
	reminderOffsetMin: number | null;
	tokens: ParsedToken[];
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
}

const DAY_MS = 86_400_000;

/** The number of days in `month` (1–12) of `year`. */
function daysInMonth(year: number, month: number): number {
	return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addDays(date: LocalDate, days: number): LocalDate {
	const at = new Date(Date.UTC(date.year, date.month - 1, date.day) + days * DAY_MS);
	return { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1, day: at.getUTCDate() };
}

/** Calendar months, clamped to the target month's length (31 Jan + 1 = 28 Feb). */
function addMonths(date: LocalDate, months: number): LocalDate {
	const index = date.year * 12 + (date.month - 1) + months;
	const year = Math.floor(index / 12);
	const month = (index % 12) + 1;
	return { year, month, day: Math.min(date.day, daysInMonth(year, month)) };
}

/** 0 = Sunday … 6 = Saturday, from the calendar fields alone. */
function dayOfWeek(date: LocalDate): number {
	return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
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

// ---------------------------------------------------------------------------
// Timezone bridge — Intl parts in, UTC instants out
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

interface ZonedClock {
	date: LocalDate;
	hour: number;
	minute: number;
	second: number;
}

/** The wall-clock reading of `instant` in `timeZone`. */
function zonedClock(instant: Date, timeZone: string): ZonedClock {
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
	return { date: { year, month, day }, hour, minute, second };
}

/**
 * The UTC instant of a wall-clock time in `timeZone`. The offset is read from
 * the candidate instant and corrected, never assumed — no `Date.parse` of a
 * local string and no host-zone arithmetic.
 */
function instantAt(timeZone: string, date: LocalDate, time: LocalTime): Date {
	const wall = Date.UTC(date.year, date.month - 1, date.day, time.hour, time.minute, 0, 0);
	let stamp = wall;
	for (let attempt = 0; attempt < 4; attempt += 1) {
		const clock = zonedClock(new Date(stamp), timeZone);
		const seen = Date.UTC(
			clock.date.year,
			clock.date.month - 1,
			clock.date.day,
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

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/** Unicode-aware word character test (the brief's `\p{L}\p{N}` boundary law). */
const WORD_CHAR = /[\p{L}\p{N}\p{M}]/u;

function isWordChar(character: string): boolean {
	return character !== "" && WORD_CHAR.test(character);
}

function startsAtBoundary(text: string, start: number): boolean {
	return start === 0 || !isWordChar(text.charAt(start - 1));
}

function endsAtBoundary(text: string, end: number): boolean {
	return !isWordChar(text.charAt(end));
}

const RELATIVE_DAYS: Record<string, number> = { today: 0, tonight: 0, tomorrow: 1, tmrw: 1 };

const MONTH_ALIASES: Record<string, number> = {
	jan: 1,
	january: 1,
	feb: 2,
	february: 2,
	mar: 3,
	march: 3,
	apr: 4,
	april: 4,
	may: 5,
	jun: 6,
	june: 6,
	jul: 7,
	july: 7,
	aug: 8,
	august: 8,
	sep: 9,
	sept: 9,
	september: 9,
	oct: 10,
	october: 10,
	nov: 11,
	november: 11,
	dec: 12,
	december: 12,
};

const MONTH_PATTERN =
	"jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

const WEEKDAY_ALIASES: Record<string, number> = {
	sun: 0,
	sunday: 0,
	mon: 1,
	monday: 1,
	tue: 2,
	tues: 2,
	tuesday: 2,
	wed: 3,
	weds: 3,
	wednesday: 3,
	thu: 4,
	thur: 4,
	thurs: 4,
	thursday: 4,
	fri: 5,
	friday: 5,
	sat: 6,
	saturday: 6,
};

const WEEKDAY_PATTERN =
	"sunday|sun|monday|mon|tuesday|tues|tue|wednesday|weds|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat";

const RELATIVE_RE = /^(today|tonight|tomorrow|tmrw)/iu;
const WEEKDAY_RE = new RegExp(`^(?:(next|this)\\s+)?(${WEEKDAY_PATTERN})`, "iu");
const MONTH_DAY_RE = new RegExp(
	`^(${MONTH_PATTERN})\\.?\\s+(\\d{1,2})(?!\\d)(?:st|nd|rd|th)?(?:\\s*,?\\s*(\\d{4}))?`,
	"i",
);
const DAY_MONTH_RE = new RegExp(
	`^(\\d{1,2})(?!\\d)(?:st|nd|rd|th)?\\s+(${MONTH_PATTERN})\\.?(?:\\s*,?\\s*(\\d{4}))?`,
	"i",
);
const ISO_DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/;
const DAY_MONTH_NUMERIC_RE = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?(?!\d)/;
const IN_DURATION_RE = /^in\s+(\d+)\s+(days|day|weeks|week|months|month)/iu;
const END_OF_MONTH_RE = /^end\s+of\s+(?:the\s+)?month/iu;
const THE_NTH_RE = /^the\s+(\d{1,2})(?:st|nd|rd|th)/iu;

/** A matched date phrase: its end offset and the local calendar day. */
interface DateMatch {
	end: number;
	date: LocalDate;
	/** `tonight` carries an implicit 21:00; a real time token can override it. */
	time: LocalTime | null;
}

/** The next occurrence of a month/day, this year or next (leap days included). */
function nextAnnual(month: number, day: number, today: LocalDate): LocalDate | null {
	if (month < 1 || month > 12 || day < 1 || day > 31) return null;
	let year = today.year;
	if (month < today.month || (month === today.month && day < today.day)) year += 1;
	for (let attempt = 0; attempt < 8; attempt += 1) {
		if (day <= daysInMonth(year, month)) return { year, month, day };
		year += 1;
	}
	return null;
}

/** An explicit calendar day, rejected if the year/month/day does not exist. */
function explicitDate(year: number, month: number, day: number): LocalDate | null {
	if (month < 1 || month > 12 || day < 1) return null;
	if (day > daysInMonth(year, month)) return null;
	return { year, month, day };
}

/**
 * The first matching date phrase at `start`, longest match first. Returns
 * `null` when nothing here is a date, including invalid calendar days.
 */
function matchDate(text: string, start: number, today: LocalDate): DateMatch | null {
	if (!startsAtBoundary(text, start)) return null;
	const rest = text.slice(start);
	let best: DateMatch | null = null;
	const take = (length: number, date: LocalDate | null, time: LocalTime | null = null): void => {
		if (date === null) return;
		const end = start + length;
		if (!endsAtBoundary(text, end)) return;
		if (best === null || end > best.end) best = { end, date, time };
	};

	// today / tonight / tomorrow / tmrw
	const relative = RELATIVE_RE.exec(rest);
	if (relative !== null) {
		const word = relative[1]!.toLowerCase();
		const days = RELATIVE_DAYS[word] ?? 0;
		take(relative[0].length, addDays(today, days), word === "tonight" ? { hour: 21, minute: 0 } : null);
	}

	// [next|this] <weekday>
	const weekday = WEEKDAY_RE.exec(rest);
	if (weekday !== null) {
		const frame = (weekday[1] ?? "").toLowerCase();
		const target = WEEKDAY_ALIASES[weekday[2]!.toLowerCase()];
		if (target !== undefined) {
			const ahead = (target - dayOfWeek(today) + 7) % 7;
			// "next X" is strictly after today; "this X" and a bare weekday are
			// the coming one (today if it is that day).
			take(weekday[0].length, addDays(today, frame === "next" && ahead === 0 ? 7 : ahead));
		}
	}

	// <month> <day> [year]
	const monthDay = MONTH_DAY_RE.exec(rest);
	if (monthDay !== null) {
		const month = MONTH_ALIASES[monthDay[1]!.toLowerCase()];
		const day = Number(monthDay[2]);
		if (month !== undefined) {
			const year = monthDay[3] === undefined ? null : Number(monthDay[3]);
			take(monthDay[0].length, year === null ? nextAnnual(month, day, today) : explicitDate(year, month, day));
		}
	}

	// <day> <month> [year]
	const dayMonth = DAY_MONTH_RE.exec(rest);
	if (dayMonth !== null) {
		const day = Number(dayMonth[1]);
		const month = MONTH_ALIASES[dayMonth[2]!.toLowerCase()];
		if (month !== undefined) {
			const year = dayMonth[3] === undefined ? null : Number(dayMonth[3]);
			take(dayMonth[0].length, year === null ? nextAnnual(month, day, today) : explicitDate(year, month, day));
		}
	}

	// YYYY-MM-DD
	const iso = ISO_DATE_RE.exec(rest);
	if (iso !== null) {
		take(iso[0].length, explicitDate(Number(iso[1]), Number(iso[2]), Number(iso[3])));
	}

	// D/M and D/M/YYYY — day first, the owner's locale.
	const numeric = DAY_MONTH_NUMERIC_RE.exec(rest);
	if (numeric !== null) {
		const day = Number(numeric[1]);
		const month = Number(numeric[2]);
		let date: LocalDate | null;
		if (numeric[3] === undefined) {
			date = nextAnnual(month, day, today);
		} else {
			const raw = Number(numeric[3]);
			date = explicitDate(raw < 100 ? 2000 + raw : raw, month, day);
		}
		take(numeric[0].length, date);
	}

	// in N days|weeks|months
	const duration = IN_DURATION_RE.exec(rest);
	if (duration !== null) {
		const amount = Number(duration[1]);
		const unit = duration[2]!.toLowerCase();
		let date: LocalDate | null = null;
		if (Number.isSafeInteger(amount) && amount >= 0) {
			if (unit.startsWith("day")) date = addDays(today, amount);
			else if (unit.startsWith("week")) date = addDays(today, amount * 7);
			else date = addMonths(today, amount);
		}
		take(duration[0].length, date);
	}

	// end of month
	const endOfMonth = END_OF_MONTH_RE.exec(rest);
	if (endOfMonth !== null) {
		take(endOfMonth[0].length, { year: today.year, month: today.month, day: daysInMonth(today.year, today.month) });
	}

	// the Nth — this month, or the next month that actually has that day
	const nth = THE_NTH_RE.exec(rest);
	if (nth !== null) {
		const day = Number(nth[1]);
		if (day >= 1 && day <= 31) {
			let year = today.year;
			let month = today.month;
			if (day < today.day) month += 1;
			let date: LocalDate | null = null;
			for (let attempt = 0; attempt < 24; attempt += 1) {
				if (month > 12) {
					month -= 12;
					year += 1;
				}
				if (day <= daysInMonth(year, month)) {
					date = { year, month, day };
					break;
				}
				month += 1;
			}
			take(nth[0].length, date);
		}
	}

	return best;
}

// ---------------------------------------------------------------------------
// Times, priority, projects and labels
// ---------------------------------------------------------------------------

const AT_PREFIX_RE = /^at\s+/iu;
const MERIDIEM_RE = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?![\p{L}\p{N}])/iu;
const CLOCK_RE = /^(\d{1,2}):(\d{2})(?![\p{L}\p{N}])/u;
const TIME_WORD_RE = /^(noon|midnight|morning|afternoon|evening|night)(?![\p{L}\p{N}])/iu;
const PRIORITY_BANG_RE = /^!([1-4])(?![\p{L}\p{N}])/u;
const PRIORITY_P_RE = /^[pP]([1-4])(?![\p{L}\p{N}])/u;
const TAG_RE = /^[#@]([\p{L}\p{N}\p{M}_-]+)/u;

const TIME_WORDS: Record<string, LocalTime> = {
	noon: { hour: 12, minute: 0 },
	midnight: { hour: 0, minute: 0 },
	morning: { hour: 9, minute: 0 },
	afternoon: { hour: 14, minute: 0 },
	evening: { hour: 19, minute: 0 },
	night: { hour: 21, minute: 0 },
};

function pad2(value: number): string {
	return String(value).padStart(2, "0");
}

interface TimeMatch {
	end: number;
	time: LocalTime;
}

/** A clock time, with an optional "at " prefix (which is part of the span). */
function matchTime(text: string, start: number): TimeMatch | null {
	if (!startsAtBoundary(text, start)) return null;
	const rest = text.slice(start);
	const at = AT_PREFIX_RE.exec(rest);
	const skip = at === null ? 0 : at[0].length;
	const body = rest.slice(skip);
	let time: LocalTime | null = null;
	let length = 0;

	const meridiem = MERIDIEM_RE.exec(body);
	if (meridiem !== null) {
		const raw = Number(meridiem[1]);
		const minute = meridiem[2] === undefined ? 0 : Number(meridiem[2]);
		if (raw >= 1 && raw <= 12 && minute <= 59) {
			const marker = meridiem[3]!.toLowerCase();
			let hour: number;
			if (marker === "am") hour = raw === 12 ? 0 : raw;
			else hour = raw === 12 ? 12 : raw + 12;
			time = { hour, minute };
			length = meridiem[0].length;
		}
	}
	if (time === null) {
		const clock = CLOCK_RE.exec(body);
		if (clock !== null) {
			const hour = Number(clock[1]);
			const minute = Number(clock[2]);
			if (hour <= 23 && minute <= 59) {
				time = { hour, minute };
				length = clock[0].length;
			}
		}
	}
	if (time === null) {
		const word = TIME_WORD_RE.exec(body);
		if (word !== null) {
			const mapped = TIME_WORDS[word[1]!.toLowerCase()];
			if (mapped !== undefined) {
				time = mapped;
				length = word[0].length;
			}
		}
	}
	if (time === null) return null;
	const end = start + skip + length;
	if (!endsAtBoundary(text, end)) return null;
	return { end, time };
}

interface PriorityMatch {
	end: number;
	priority: 1 | 2 | 3 | 4;
}

/** `!1`–`!4` or `p1`–`p4`; a bare `!` or `!5` is text. */
function matchPriority(text: string, start: number): PriorityMatch | null {
	if (!startsAtBoundary(text, start)) return null;
	const rest = text.slice(start);
	const match = PRIORITY_BANG_RE.exec(rest) ?? PRIORITY_P_RE.exec(rest);
	if (match === null) return null;
	const end = start + match[0].length;
	if (!endsAtBoundary(text, end)) return null;
	return { end, priority: Number(match[1]) as 1 | 2 | 3 | 4 };
}

/**
 * Resolve a `#name` / `@name` token against the context: an exact name wins,
 * then a unique case-insensitive prefix. Unknown names return null and stay
 * in the title — the parser never invents a project or a label.
 */
function resolveNamed(name: string, items: { id: string; name: string }[]): string | null {
	const wanted = name.toLowerCase();
	const exact = items.find((item) => item.name.toLowerCase() === wanted);
	if (exact !== undefined) return exact.id;
	const prefixed = items.filter((item) => item.name.toLowerCase().startsWith(wanted));
	return prefixed.length === 1 ? prefixed[0]!.id : null;
}

interface TagMatch {
	end: number;
	id: string;
}

function matchTag(
	text: string,
	start: number,
	sigil: "#" | "@",
	items: { id: string; name: string }[],
): TagMatch | null {
	if (!startsAtBoundary(text, start)) return null;
	if (text.charAt(start) !== sigil) return null;
	const match = TAG_RE.exec(text.slice(start));
	if (match === null) return null;
	const end = start + match[0].length;
	if (!endsAtBoundary(text, end)) return null;
	const id = resolveNamed(match[1]!, items);
	return id === null ? null : { end, id };
}

// ---------------------------------------------------------------------------
// Recurrence — phrase to RRULE; segment 04 expands it
// ---------------------------------------------------------------------------

const RECURRENCE_EVERY_RE = /^every(!)?\s+/iu;
const RECURRENCE_DAILY_RE = /^daily(?![\p{L}\p{N}])/iu;
const WEEKDAY_TOKEN_RE = new RegExp(`^(${WEEKDAY_PATTERN})(?![\\p{L}\\p{N}])`, "iu");
const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const WEEKDAY_WORD_RE = /^weekdays?(?![\p{L}\p{N}])/iu;
const WORKDAY_WORD_RE = /^workdays?(?![\p{L}\p{N}])/iu;
const LAST_DAY_OF_MONTH_RE = /^last\s+day\s+of\s+(?:the\s+)?month(?![\p{L}\p{N}])/iu;
const ORDINAL_WEEKDAY_RE = new RegExp(
	`^(?:(\\d{1,2})(?:st|nd|rd|th)|last)\\s+(${WEEKDAY_PATTERN})(?![\\p{L}\\p{N}])`,
	"iu",
);
const INTERVAL_UNIT_RE =
	/^(\d+)\s+(days|day|weeks|week|months|month|hours|hour|years|year)(?![\p{L}\p{N}])/iu;
const BARE_UNIT_RE = /^(days|day|weeks|week|months|month|hours|hour|years|year)(?![\p{L}\p{N}])/iu;
const CLAUSE_STARTING_RE = /^starting\s+/iu;
const CLAUSE_UNTIL_RE = /^until\s+/iu;
const CLAUSE_FOR_RE = /^for\s+(\d+)\s+(days|day|weeks|week|months|month)(?![\p{L}\p{N}])/iu;

const UNIT_FREQUENCY: Record<string, string> = {
	day: "DAILY",
	days: "DAILY",
	week: "WEEKLY",
	weeks: "WEEKLY",
	month: "MONTHLY",
	months: "MONTHLY",
	hour: "HOURLY",
	hours: "HOURLY",
	year: "YEARLY",
	years: "YEARLY",
};

function byDayCode(name: string): string {
	const index = WEEKDAY_ALIASES[name.toLowerCase()];
	return index === undefined ? "" : WEEKDAY_CODES[index]!;
}

interface WeekdayListMatch {
	length: number;
	byday: string;
}

/** `mon,wed`, `monday, friday`, `mon and wed` — at least one weekday. */
function matchWeekdayList(after: string): WeekdayListMatch | null {
	const first = WEEKDAY_TOKEN_RE.exec(after);
	if (first === null) return null;
	const days = [byDayCode(first[1]!)];
	let length = first[0].length;
	for (;;) {
		const separator = /^(?:\s*,\s*|\s+and\s+)/iu.exec(after.slice(length));
		if (separator === null) break;
		const next = WEEKDAY_TOKEN_RE.exec(after.slice(length + separator[0].length));
		if (next === null) break;
		days.push(byDayCode(next[1]!));
		length += separator[0].length + next[0].length;
	}
	return { length, byday: days.join(",") };
}

interface RecurrenceCore {
	length: number;
	freq: string;
	interval: number;
	byday: string | null;
	bymonthday: string | null;
}

/** The frequency phrase after `every ` / after `daily`. */
function matchRecurrenceCore(after: string): RecurrenceCore | null {
	const lastDay = LAST_DAY_OF_MONTH_RE.exec(after);
	if (lastDay !== null) {
		return { length: lastDay[0].length, freq: "MONTHLY", interval: 1, byday: null, bymonthday: "-1" };
	}

	const ordinal = ORDINAL_WEEKDAY_RE.exec(after);
	if (ordinal !== null) {
		const value = ordinal[1] === undefined ? -1 : Number(ordinal[1]);
		if (value === 0 || value > 5) return null;
		return {
			length: ordinal[0].length,
			freq: "MONTHLY",
			interval: 1,
			byday: `${value === -1 ? "-1" : value}${byDayCode(ordinal[2]!)}`,
			bymonthday: null,
		};
	}

	const weekdays = WEEKDAY_WORD_RE.exec(after);
	if (weekdays !== null) {
		return {
			length: weekdays[0].length,
			freq: "WEEKLY",
			interval: 1,
			byday: "MO,TU,WE,TH,FR",
			bymonthday: null,
		};
	}
	const workdays = WORKDAY_WORD_RE.exec(after);
	if (workdays !== null) {
		return {
			length: workdays[0].length,
			freq: "WEEKLY",
			interval: 1,
			byday: "MO,TU,WE,TH,FR",
			bymonthday: null,
		};
	}

	const list = matchWeekdayList(after);
	if (list !== null) {
		return { length: list.length, freq: "WEEKLY", interval: 1, byday: list.byday, bymonthday: null };
	}

	const interval = INTERVAL_UNIT_RE.exec(after);
	if (interval !== null) {
		const amount = Number(interval[1]);
		const freq = UNIT_FREQUENCY[interval[2]!.toLowerCase()];
		if (freq === undefined || !Number.isSafeInteger(amount) || amount < 1) return null;
		return { length: interval[0].length, freq, interval: amount, byday: null, bymonthday: null };
	}

	const bare = BARE_UNIT_RE.exec(after);
	if (bare !== null) {
		return {
			length: bare[0].length,
			freq: UNIT_FREQUENCY[bare[1]!.toLowerCase()]!,
			interval: 1,
			byday: null,
			bymonthday: null,
		};
	}

	return null;
}

/** How many occurrences a `for <n> <unit>` span means at this frequency. */
function occurrenceCount(freq: string, interval: number, amount: number, unit: string): number {
	const days = unit === "days" ? amount : unit === "weeks" ? amount * 7 : null;
	const months = unit === "months" ? amount : days === null ? null : days / 30;
	let raw: number;
	switch (freq) {
		case "HOURLY":
			raw = ((days ?? 0) * 24) / interval;
			break;
		case "DAILY":
			raw = (days ?? (months ?? 0) * 30) / interval;
			break;
		case "WEEKLY":
			raw = (days ?? (months ?? 0) * 30) / (7 * interval);
			break;
		case "MONTHLY":
			raw = (months ?? (days ?? 0) / 30) / interval;
			break;
		default:
			raw = (months ?? (days ?? 0) / 30) / (12 * interval);
			break;
	}
	return Math.max(1, Math.ceil(raw - 1e-9));
}

interface RecurrenceMatch {
	end: number;
	rule: string;
	mode: "fixed" | "completion";
	/** `starting <date>` — the first occurrence, if the phrase has one. */
	start: LocalDate | null;
}

function matchRecurrence(text: string, start: number, today: LocalDate): RecurrenceMatch | null {
	if (!startsAtBoundary(text, start)) return null;
	const rest = text.slice(start);
	let mode: "fixed" | "completion" = "fixed";
	let core: RecurrenceCore | null;
	let coreStart: number;

	const every = RECURRENCE_EVERY_RE.exec(rest);
	if (every !== null) {
		if (every[1] !== undefined) mode = "completion";
		coreStart = start + every[0].length;
		core = matchRecurrenceCore(text.slice(coreStart));
		if (core === null) return null;
	} else if (RECURRENCE_DAILY_RE.test(rest)) {
		coreStart = start + "daily".length;
		core = { length: 0, freq: "DAILY", interval: 1, byday: null, bymonthday: null };
	} else {
		return null;
	}

	let end = coreStart + core.length;
	let startDate: LocalDate | null = null;
	let until: LocalDate | null = null;
	let span: { amount: number; unit: string } | null = null;

	for (;;) {
		const space = /^\s+/u.exec(text.slice(end));
		if (space === null) break;
		const clauseStart = end + space[0].length;
		const clause = text.slice(clauseStart);

		const starting = CLAUSE_STARTING_RE.exec(clause);
		if (starting !== null) {
			const date = matchDate(text, clauseStart + starting[0].length, today);
			if (date === null) break;
			startDate = date.date;
			end = date.end;
			continue;
		}

		const untilClause = CLAUSE_UNTIL_RE.exec(clause);
		if (untilClause !== null) {
			const date = matchDate(text, clauseStart + untilClause[0].length, today);
			if (date === null) break;
			until = date.date;
			end = date.end;
			continue;
		}

		const forClause = CLAUSE_FOR_RE.exec(clause);
		if (forClause !== null) {
			span = { amount: Number(forClause[1]), unit: forClause[2]!.toLowerCase() };
			end = clauseStart + forClause[0].length;
			continue;
		}

		break;
	}

	const parts = [`FREQ=${core.freq}`];
	if (core.interval > 1) parts.push(`INTERVAL=${core.interval}`);
	if (core.byday !== null) parts.push(`BYDAY=${core.byday}`);
	if (core.bymonthday !== null) parts.push(`BYMONTHDAY=${core.bymonthday}`);
	if (span !== null && span.amount >= 1) {
		parts.push(`COUNT=${occurrenceCount(core.freq, core.interval, span.amount, span.unit)}`);
	} else if (until !== null) {
		parts.push(`UNTIL=${until.year}${pad2(until.month)}${pad2(until.day)}`);
	}

	return { end, rule: parts.join(";"), mode, start: startDate };
}

// ---------------------------------------------------------------------------
// Parse state and scan
// ---------------------------------------------------------------------------

interface ParseState {
	date: LocalDate | null;
	time: LocalTime | null;
	/** An explicit time token beats `tonight`'s implicit 21:00. */
	timeLocked: boolean;
	priority: 1 | 2 | 3 | 4;
	prioritySet: boolean;
	projectId: string | null;
	labelIds: string[];
	recurrenceRule: string | null;
	recurrenceMode: "fixed" | "completion" | null;
	tokens: ParsedToken[];
}

/** One candidate at the current position; the longest one wins. */
interface Candidate {
	end: number;
	kind: ParsedToken["kind"];
	value: string;
	apply(state: ParseState): void;
}

function dateCandidate(match: DateMatch): Candidate {
	return {
		end: match.end,
		kind: "date",
		value: isoLocalDate(match.date),
		apply(state) {
			if (state.date === null) state.date = match.date;
			if (match.time !== null && state.time === null && !state.timeLocked) state.time = match.time;
		},
	};
}

function timeCandidate(match: TimeMatch): Candidate {
	return {
		end: match.end,
		kind: "time",
		value: `${pad2(match.time.hour)}:${pad2(match.time.minute)}`,
		apply(state) {
			if (!state.timeLocked) {
				state.time = match.time;
				state.timeLocked = true;
			}
		},
	};
}

function priorityCandidate(match: PriorityMatch): Candidate {
	return {
		end: match.end,
		kind: "priority",
		value: String(match.priority),
		apply(state) {
			if (!state.prioritySet) {
				state.priority = match.priority;
				state.prioritySet = true;
			}
		},
	};
}

function projectCandidate(match: TagMatch): Candidate {
	return {
		end: match.end,
		kind: "project",
		value: match.id,
		apply(state) {
			if (state.projectId === null) state.projectId = match.id;
		},
	};
}

function labelCandidate(match: TagMatch): Candidate {
	return {
		end: match.end,
		kind: "label",
		value: match.id,
		apply(state) {
			if (!state.labelIds.includes(match.id)) state.labelIds.push(match.id);
		},
	};
}

function recurrenceCandidate(match: RecurrenceMatch): Candidate {
	return {
		end: match.end,
		kind: "recurrence",
		value: match.rule,
		apply(state) {
			if (state.recurrenceRule === null) {
				state.recurrenceRule = match.rule;
				state.recurrenceMode = match.mode;
			}
			if (match.start !== null && state.date === null) state.date = match.start;
		},
	};
}

function rebuildTitle(text: string, tokens: ParsedToken[]): string {
	const collapse = (value: string): string => value.replace(/\s+/gu, " ").trim();
	if (tokens.length === 0) return collapse(text);
	let title = "";
	let cursor = 0;
	for (const token of tokens) {
		title += text.slice(cursor, token.start);
		cursor = token.end;
	}
	title += text.slice(cursor);
	const stripped = collapse(title);
	// The user typed only tokens: the title keeps the words they typed.
	return stripped === "" ? collapse(text) : stripped;
}

function buildDue(
	state: ParseState,
	today: LocalDate,
	now: Date,
	timeZone: string,
): { dueAt: string | null; dueHasTime: boolean } {
	if (state.date !== null) {
		const time = state.time ?? { hour: 0, minute: 0 };
		return {
			dueAt: instantAt(timeZone, state.date, time).toISOString(),
			dueHasTime: state.time !== null,
		};
	}
	if (state.time !== null) {
		// A time with no date is the next time that time comes round.
		const todayAt = instantAt(timeZone, today, state.time);
		const date = todayAt.getTime() < now.getTime() ? addDays(today, 1) : today;
		return { dueAt: instantAt(timeZone, date, state.time).toISOString(), dueHasTime: true };
	}
	return { dueAt: null, dueHasTime: false };
}

export function parseCapture(text: string, ctx: ParseContext): ParsedCapture {
	const today = zonedClock(ctx.now, ctx.timeZone).date;
	const state: ParseState = {
		date: null,
		time: null,
		timeLocked: false,
		priority: 4,
		prioritySet: false,
		projectId: null,
		labelIds: [],
		recurrenceRule: null,
		recurrenceMode: null,
		tokens: [],
	};

	let index = 0;
	while (index < text.length) {
		if (!startsAtBoundary(text, index)) {
			index += 1;
			continue;
		}
		const candidates: Candidate[] = [];
		if (ctx.smartDates) {
			const date = matchDate(text, index, today);
			if (date !== null) candidates.push(dateCandidate(date));
			const time = matchTime(text, index);
			if (time !== null) candidates.push(timeCandidate(time));
			const recurrence = matchRecurrence(text, index, today);
			if (recurrence !== null) candidates.push(recurrenceCandidate(recurrence));
		}
		const priority = matchPriority(text, index);
		if (priority !== null) candidates.push(priorityCandidate(priority));
		const project = matchTag(text, index, "#", ctx.projects);
		if (project !== null) candidates.push(projectCandidate(project));
		const label = matchTag(text, index, "@", ctx.labels);
		if (label !== null) candidates.push(labelCandidate(label));
		if (candidates.length === 0) {
			index += 1;
			continue;
		}
		// Longest match wins at each position; ties keep matcher order.
		let chosen = candidates[0]!;
		for (const candidate of candidates) {
			if (candidate.end > chosen.end) chosen = candidate;
		}
		chosen.apply(state);
		state.tokens.push({ kind: chosen.kind, start: index, end: chosen.end, value: chosen.value });
		index = chosen.end;
	}

	const { dueAt, dueHasTime } = buildDue(state, today, ctx.now, ctx.timeZone);
	return {
		title: rebuildTitle(text, state.tokens),
		kind: "capture",
		dueAt,
		dueHasTime,
		recurrenceRule: state.recurrenceRule,
		recurrenceMode: state.recurrenceMode,
		priority: state.priority,
		projectId: state.projectId,
		labelIds: state.labelIds,
		reminderOffsetMin: null,
		tokens: state.tokens,
	};
}
