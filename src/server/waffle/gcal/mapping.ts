/**
 * PURE EVENT MAPPING (segment 12.2, design §9.1–§9.2).
 *
 * The mirror's vocabulary lives here: a Waffle object becomes a Google event
 * body and a Google start becomes a Waffle due. No db, no fetch, no clock —
 * a caller passes the rows and (for a class block) the term; the functions
 * are deterministic, so sync can fingerprint their output to decide whether
 * anything actually changed.
 *
 * THE CONTRACT the tests pin (design §9.1):
 *  - summary `[CODE] title` for course-linked, `[PROJECT] title` otherwise
 *    (`[Inbox]` when a task has no project);
 *  - description carries the notes, `Priority P<n>`, the `waffle://…` deep
 *    link, and `extendedProperties.private.waffleTaskId` + `waffleKind`;
 *  - `date` for all-day (end date exclusive), `dateTime` + `timeZone` for
 *    timed;
 *  - ONE RRULE for a recurring task (one event, never N);
 *  - `colorId` from the project/course colour (nearest Google palette entry)
 *    or the priority map;
 *  - `reminders.overrides` are RELATIVE offsets only, max 5,
 *    `useDefault: false` (Google must never add its own reminders).
 */

import { instantAt, parseInstant, zonedDate } from "../../../core/waffle/recurrence.ts";
import type {
	Assessment,
	ClassBlock,
	Course,
	Project,
	Reminder,
	Task,
	Term,
} from "../../../core/waffle/types.ts";
import type { GcalEvent, GcalEventDateTime } from "./client.ts";

/** The one local zone the Waffle design pins (design §7.1, §8.2). */
export const GCAL_TIME_ZONE = "Asia/Kuala_Lumpur";

/** The body this segment writes to `events.insert` / `events.patch`. */
export interface GcalEventInput {
	summary: string;
	description: string;
	start: GcalEventDateTime;
	end: GcalEventDateTime;
	recurrence?: string[];
	colorId: string;
	extendedProperties: { private: Record<string, string> };
	reminders: { useDefault: boolean; overrides: { method: "popup"; minutes: number }[] };
}

/** Google's event colour palette (`colorId` 1–11). */
const GOOGLE_COLORS: Record<string, string> = {
	"1": "#a4bdfc", // Lavender
	"2": "#7ae7bf", // Sage
	"3": "#dbadff", // Grape
	"4": "#ff887c", // Flamingo
	"5": "#fbd75b", // Banana
	"6": "#ffb878", // Tangerine
	"7": "#46d6db", // Peacock
	"8": "#e1e1e1", // Graphite
	"9": "#5484ed", // Blueberry
	"10": "#51b749", // Basil
	"11": "#dc2127", // Tomato
};

/** The fixed priority→colour map used when no project/course colour exists. */
const PRIORITY_COLORS: Record<number, string> = { 1: "11", 2: "6", 3: "5", 4: "9" };
const DEFAULT_COLOR_ID = "9";

const MAX_EVENT_REMINDERS = 5;
const DEFAULT_DURATION_MIN = 30;
const WEEKDAY_CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;

interface DateParts {
	year: number;
	month: number;
	day: number;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
	const match = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
	if (!match) return null;
	const value = match[1]!;
	return {
		r: Number.parseInt(value.slice(0, 2), 16),
		g: Number.parseInt(value.slice(2, 4), 16),
		b: Number.parseInt(value.slice(4, 6), 16),
	};
}

/** Nearest Google palette id for a project/course colour; blueberry default. */
export function colorIdForHex(hex: string | null | undefined): string {
	if (typeof hex !== "string") return DEFAULT_COLOR_ID;
	const target = hexToRgb(hex);
	if (target === null) return DEFAULT_COLOR_ID;
	let best = DEFAULT_COLOR_ID;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const [id, paletteHex] of Object.entries(GOOGLE_COLORS)) {
		const candidate = hexToRgb(paletteHex)!;
		const distance =
			(target.r - candidate.r) ** 2 + (target.g - candidate.g) ** 2 + (target.b - candidate.b) ** 2;
		if (distance < bestDistance) {
			bestDistance = distance;
			best = id;
		}
	}
	return best;
}

/** The priority fallback (P1 tomato … P4 blueberry). */
export function colorIdForPriority(priority: number): string {
	return PRIORITY_COLORS[priority] ?? DEFAULT_COLOR_ID;
}

function pad(value: number): string {
	return String(value).padStart(2, "0");
}

function dateString(parts: DateParts): string {
	return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

function addDays(parts: DateParts, days: number): DateParts {
	const ms = Date.UTC(parts.year, parts.month - 1, parts.day) + days * 86_400_000;
	const date = new Date(ms);
	return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function parseDateString(value: string): DateParts | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) return null;
	return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

/** Monday = 1 … Sunday = 7 for a UTC-midnight millisecond value. */
function isoWeekday(ms: number): number {
	const day = new Date(ms).getUTCDay();
	return day === 0 ? 7 : day;
}

/** The local calendar date of an instant in `timeZone`. */
function localDateOf(instant: string, timeZone: string): DateParts | null {
	const parsed = parseInstant(instant, timeZone);
	return zonedDate(parsed, timeZone);
}

function timedEvent(
	dueAt: string,
	timeZone: string,
	durationMin: number | null,
): { start: GcalEventDateTime; end: GcalEventDateTime } {
	const start = parseInstant(dueAt, timeZone);
	const end = new Date(start.getTime() + (durationMin ?? DEFAULT_DURATION_MIN) * 60_000);
	return {
		start: { dateTime: start.toISOString(), timeZone },
		end: { dateTime: end.toISOString(), timeZone },
	};
}

function allDayEvent(dueAt: string, timeZone: string): { start: GcalEventDateTime; end: GcalEventDateTime } {
	const day = localDateOf(dueAt, timeZone);
	if (day === null) throw new Error("due instant is not parseable");
	const next = addDays(day, 1);
	return { start: { date: dateString(day) }, end: { date: dateString(next) } };
}

/** Google's RRULE line: one rule, date-only UNTIL made UTC for a timed event. */
export function googleRule(rule: string, allDay: boolean): string {
	const body = rule.replace(/^RRULE:/i, "");
	const normalised = allDay
		? body
		: body.replace(/(^|;)UNTIL=(\d{8})(?=;|$)/, "$1UNTIL=$2T235959Z");
	return `RRULE:${normalised}`;
}

/** Relative, enabled reminders → overrides, earliest first, max 5. */
function remindersFor(reminders: Reminder[] | undefined): GcalEventInput["reminders"] {
	const offsets = (reminders ?? [])
		.filter((reminder) => reminder.enabled && reminder.kind === "relative" && reminder.offsetMin !== null)
		.map((reminder) => reminder.offsetMin as number)
		.filter((minutes) => Number.isInteger(minutes) && minutes >= 0)
		.sort((a, b) => b - a)
		.slice(0, MAX_EVENT_REMINDERS);
	return {
		useDefault: false,
		overrides: offsets.map((minutes) => ({ method: "popup" as const, minutes })),
	};
}

function privateProperties(objectId: string, kind: string): GcalEventInput["extendedProperties"] {
	return { private: { waffleTaskId: objectId, waffleKind: kind } };
}

function descriptionOf(lines: (string | null | undefined)[]): string {
	return lines.filter((line): line is string => typeof line === "string" && line.trim() !== "").join("\n");
}

export interface TaskEventInput {
	task: Task;
	project?: Project | null;
	reminders?: Reminder[];
	timeZone?: string;
}

/** Task → event body. The caller must hold a due date (sync checks first). */
export function taskToEvent(input: TaskEventInput): GcalEventInput {
	const { task, project = null, reminders, timeZone = GCAL_TIME_ZONE } = input;
	if (task.dueAt === null) throw new Error("task has no due date to mirror");
	const allDay = !task.dueHasTime;
	const when = allDay
		? allDayEvent(task.dueAt, timeZone)
		: timedEvent(task.dueAt, timeZone, task.durationMin);

	const prefix = project === null ? "[Inbox]" : `[${project.name}]`;
	const event: GcalEventInput = {
		summary: `${prefix} ${task.title}`,
		description: descriptionOf([
			task.notes,
			`Priority P${task.priority}`,
			`waffle://task/${task.id}`,
		]),
		start: when.start,
		end: when.end,
		colorId: project?.color ? colorIdForHex(project.color) : colorIdForPriority(task.priority),
		extendedProperties: privateProperties(task.id, "task"),
		reminders: remindersFor(reminders),
	};
	if (task.recurrenceRule !== null) event.recurrence = [googleRule(task.recurrenceRule, allDay)];
	return event;
}

export interface ClassBlockEventInput {
	block: ClassBlock;
	course: Course;
	term?: Term | null;
	timeZone?: string;
}

/**
 * A class block → ONE weekly event bounded by the term (design §9.1). The
 * first occurrence is the term's start date moved forward to the block's
 * weekday when necessary; UNTIL is the term's end date.
 */
export function classBlockToEvent(input: ClassBlockEventInput): GcalEventInput {
	const { block, course, term = null, timeZone = GCAL_TIME_ZONE } = input;
	const rangeStart = block.validFrom ?? term?.startDate ?? null;
	const rangeEnd = block.validTo ?? term?.endDate ?? null;
	if (rangeStart === null) throw new Error("class block needs a start date (block or term)");
	if (rangeEnd === null) throw new Error("class block needs an end date (block or term)");
	const startParts = parseDateString(rangeStart);
	const endParts = parseDateString(rangeEnd);
	if (startParts === null || endParts === null) throw new Error("class block range must be YYYY-MM-DD");

	let dayMs = Date.UTC(startParts.year, startParts.month - 1, startParts.day);
	for (let step = 0; step < 7 && isoWeekday(dayMs) !== block.weekday; step += 1) dayMs += 86_400_000;
	const first = new Date(dayMs);
	const firstParts: DateParts = {
		year: first.getUTCFullYear(),
		month: first.getUTCMonth() + 1,
		day: first.getUTCDate(),
	};
	const start = instantAt(timeZone, firstParts, {
		hour: Math.floor(block.startMin / 60),
		minute: block.startMin % 60,
		second: 0,
	});
	const end = instantAt(timeZone, firstParts, {
		hour: Math.floor(block.endMin / 60),
		minute: block.endMin % 60,
		second: 0,
	});
	const code = WEEKDAY_CODES[block.weekday - 1];
	if (code === undefined) throw new Error("class block weekday must be 1–7");
	const until = `${endParts.year}${pad(endParts.month)}${pad(endParts.day)}T235959Z`;
	const description = descriptionOf([
		course.title,
		block.room ? `Room ${block.room}` : null,
		block.kind,
		`waffle://block/${block.id}`,
	]);
	return {
		summary: `[${course.code}] ${course.title}`,
		description,
		start: { dateTime: start.toISOString(), timeZone },
		end: { dateTime: end.toISOString(), timeZone },
		recurrence: [`RRULE:FREQ=WEEKLY;BYDAY=${code};UNTIL=${until}`],
		colorId: course.color ? colorIdForHex(course.color) : colorIdForPriority(4),
		extendedProperties: privateProperties(block.id, "class-block"),
		reminders: { useDefault: false, overrides: [] },
	};
}

export interface AssessmentEventInput {
	assessment: Assessment;
	course: Course;
	timeZone?: string;
}

/** An assessment → one all-day `⚠ <course> — <title>` event (design §9.1). */
export function assessmentToEvent(input: AssessmentEventInput): GcalEventInput {
	const { assessment, course, timeZone = GCAL_TIME_ZONE } = input;
	if (assessment.dueAt === null) throw new Error("assessment has no due date to mirror");
	const when = allDayEvent(assessment.dueAt, timeZone);
	const weight = assessment.weightPct === null ? null : `Weight ${assessment.weightPct}%`;
	return {
		summary: `⚠ ${course.code} — ${assessment.title}`,
		description: descriptionOf([
			assessment.notes,
			weight,
			`waffle://assessment/${assessment.id}`,
		]),
		start: when.start,
		end: when.end,
		colorId: course.color ? colorIdForHex(course.color) : colorIdForPriority(4),
		extendedProperties: privateProperties(assessment.taskId ?? assessment.id, "assessment"),
		reminders: { useDefault: false, overrides: [] },
	};
}

export interface TaskDue {
	dueAt: string;
	dueHasTime: boolean;
	dueTimezone: string | null;
}

/**
 * A Google event's start → the Waffle due fields. `null` means "no due to
 * apply" (cancelled, start-less, or an unparseable date). All-day events
 * become local midnight in the pinned zone.
 */
export function eventToTaskDue(event: GcalEvent): TaskDue | null {
	if (event.status === "cancelled") return null;
	const start = event.start;
	if (!start) return null;
	if (typeof start.date === "string") {
		const parts = parseDateString(start.date);
		if (parts === null) return null;
		const instant = instantAt(GCAL_TIME_ZONE, parts, { hour: 0, minute: 0, second: 0 });
		return { dueAt: instant.toISOString(), dueHasTime: false, dueTimezone: null };
	}
	if (typeof start.dateTime === "string") {
		const instant = new Date(start.dateTime);
		if (Number.isNaN(instant.getTime())) return null;
		return {
			dueAt: instant.toISOString(),
			dueHasTime: true,
			dueTimezone: start.timeZone ?? GCAL_TIME_ZONE,
		};
	}
	return null;
}

/** `extendedProperties.private.waffleTaskId`, when present. */
export function waffleTaskId(event: GcalEvent): string | null {
	const value = event.extendedProperties?.private?.waffleTaskId;
	return typeof value === "string" && value !== "" ? value : null;
}

/** `extendedProperties.private.waffleKind`, when present. */
export function waffleKind(event: GcalEvent): string | null {
	const value = event.extendedProperties?.private?.waffleKind;
	return typeof value === "string" && value !== "" ? value : null;
}

/**
 * A stable string for "is the mirror already this?". sync stores it beside
 * the pushed row and skips a PATCH when it matches (no echo loops).
 */
export function eventFingerprint(event: GcalEventInput): string {
	return JSON.stringify({
		summary: event.summary,
		description: event.description,
		start: event.start,
		end: event.end,
		recurrence: event.recurrence ?? null,
		colorId: event.colorId,
		extendedProperties: event.extendedProperties,
		reminders: event.reminders,
	});
}
