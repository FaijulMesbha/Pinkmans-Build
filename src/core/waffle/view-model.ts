/**
 * WAFFLE CORE — the task view model (segment 10, design §8.3, §8.4).
 *
 * ALL sorting, grouping, filtering and human labelling lives here; the
 * components render and never decide. Pure: the clock, the timezone and the
 * organisation rows are arguments (design §7.1) — no React, no IO, no host
 * zone. Every local calendar decision goes through `Intl.DateTimeFormat`
 * parts (via `./recurrence.ts`), never `new Date("2026-11-05")`, never
 * `setMonth`.
 *
 * Today is deliberately calm (design §8.3): NOW is overdue + due today,
 * capped at seven visible rows with the rest handed back for "show all";
 * NEXT is the following seven local days grouped by day. The tone is the
 * model's, not the view's: there is no count, no streak, no scold.
 */

import {
	instantAt,
	parseRule,
	tryParseInstant,
	zonedClock,
	zonedDate,
} from "./recurrence.ts";
import type { Label, Project, Reminder, Task } from "./types.ts";

/** The one local zone (design §7.1). Repeated in component files because
 *  components may import only the core barrel; it is the same string. */
export const VIEW_TIME_ZONE = "Asia/Kuala_Lumpur";

/** A task as the task routes return it (segment 09's `TaskDetail` is this
 *  shape: labels and reminders ride along on every read). `reminders` is
 *  optional here so a plain `Task` fixture renders too. */
export interface ViewTask extends Task {
	labelIds?: string[];
	reminders?: Reminder[];
}

/** One rendered task line — the row contract shared by every list. */
export interface TaskRow {
	task: ViewTask;
	project: Project | null;
	labels: Label[];
	/** Local day (`YYYY-MM-DD`) of the due date, null when undated. */
	dayKey: string | null;
	/** "Overdue" / "Today" / "Tomorrow" / "Sat 7 Nov" / null. */
	dayLabel: string | null;
	/** "17:00" when the due carries a clock time, else null. */
	timeLabel: string | null;
	overdue: boolean;
}

/** One NEXT day, in local-day order. */
export interface DayGroup {
	key: string;
	/** "Tomorrow" / "Wed 4 Nov". */
	label: string;
	tasks: TaskRow[];
}

export interface TodayModel {
	/** The visible NOW rows (capped, default 7). */
	now: TaskRow[];
	/** NOW rows beyond the cap — the "show all" tail. */
	nowMore: TaskRow[];
	/** The next seven local days, grouped and sorted. */
	next: DayGroup[];
}

export interface TodayOptions {
	/** The view's clock. Never the host's. */
	now: Date;
	timeZone?: string;
	projects?: readonly Project[];
	labels?: readonly Label[];
	/** Visible NOW rows (design §8.3: max 7, default 7). */
	cap?: number;
}

// ---------------------------------------------------------------------------
// Local calendar helpers — Intl parts only (design §7.1)
// ---------------------------------------------------------------------------

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

interface DayParts {
	year: number;
	month: number;
	day: number;
}

function pad2(value: number): string {
	return String(value).padStart(2, "0");
}

function dayKeyOf(parts: DayParts): string {
	return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

function parseDayKey(key: string): DayParts | null {
	const match = DAY_KEY.exec(key);
	if (match === null) return null;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12 || day < 1 || day > 31) return null;
	const probe = new Date(Date.UTC(year, month - 1, day));
	if (probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
	return { year, month, day };
}

/** The local day of an instant (or a bare `YYYY-MM-DD`, returned as typed). */
export function localDayKey(value: string | Date, timeZone = VIEW_TIME_ZONE): string {
	if (typeof value === "string" && DAY_KEY.test(value)) return value;
	const instant = typeof value === "string" ? tryParseInstant(value, timeZone) : value;
	if (instant === null || Number.isNaN(instant.getTime())) {
		return typeof value === "string" ? value.slice(0, 10) : "";
	}
	return dayKeyOf(zonedDate(instant, timeZone));
}

/** Shift a local day key by whole days — UTC-field arithmetic, never
 *  `setMonth`. */
export function shiftDayKey(dayKey: string, days: number): string {
	const parts = parseDayKey(dayKey);
	if (parts === null) return dayKey;
	const at = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
	return dayKeyOf({
		year: at.getUTCFullYear(),
		month: at.getUTCMonth() + 1,
		day: at.getUTCDate(),
	});
}

/** "Today" / "Tomorrow" / "Sat 7 Nov" — the human day heading. */
export function humanDayLabel(dayKey: string, todayKey: string): string {
	if (dayKey === todayKey) return "Today";
	if (dayKey === shiftDayKey(todayKey, 1)) return "Tomorrow";
	const parts = parseDayKey(dayKey);
	if (parts === null) return dayKey;
	const at = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12));
	return new Intl.DateTimeFormat("en-GB", {
		timeZone: "UTC",
		weekday: "short",
		day: "numeric",
		month: "short",
	}).format(at);
}

/** "17:00" — the row's mono clock stamp, or null when unparseable. */
export function clockLabel(value: string | Date, timeZone = VIEW_TIME_ZONE): string | null {
	const instant = typeof value === "string" ? tryParseInstant(value, timeZone) : value;
	if (instant === null || Number.isNaN(instant.getTime())) return null;
	const clock = zonedClock(instant, timeZone);
	return `${pad2(clock.hour)}:${pad2(clock.minute)}`;
}

/** Overdue means "its instant has passed" for a timed task, and "an earlier
 *  local day" for an all-day one — an all-day task due today is not late. */
export function isOverdue(
	task: Pick<Task, "dueAt" | "dueHasTime">,
	now: Date,
	timeZone = VIEW_TIME_ZONE,
): boolean {
	if (task.dueAt === null) return false;
	const due = tryParseInstant(task.dueAt, timeZone);
	if (due === null) return false;
	if (task.dueHasTime) return due.getTime() < now.getTime();
	return localDayKey(due, timeZone) < localDayKey(now, timeZone);
}

// ---------------------------------------------------------------------------
// Today
// ---------------------------------------------------------------------------

function indexById<T extends { id: string }>(rows: readonly T[]): Map<string, T> {
	return new Map(rows.map((row) => [row.id, row]));
}

function dueMillis(task: Task): number {
	if (task.dueAt === null) return Number.POSITIVE_INFINITY;
	const at = Date.parse(task.dueAt);
	return Number.isNaN(at) ? Number.POSITIVE_INFINITY : at;
}

/** The one row order: priority (1 highest), then due instant, then the
 *  stable manual order the store keeps. */
export function compareRows(a: TaskRow, b: TaskRow): number {
	const byPriority = a.task.priority - b.task.priority;
	if (byPriority !== 0) return byPriority;
	const byDue = dueMillis(a.task) - dueMillis(b.task);
	if (byDue !== 0) return byDue;
	const byOrder = a.task.orderKey.localeCompare(b.task.orderKey);
	if (byOrder !== 0) return byOrder;
	return a.task.id.localeCompare(b.task.id);
}

function makeRow(
	task: ViewTask,
	due: Date | null,
	dayKey: string | null,
	now: Date,
	timeZone: string,
	currentDay: string,
	projects: Map<string, Project>,
	labels: Map<string, Label>,
): TaskRow {
	const overdue = isOverdue(task, now, timeZone);
	const resolved = (task.labelIds ?? [])
		.map((id) => labels.get(id))
		.filter((label): label is Label => label !== undefined);
	return {
		task,
		project: task.projectId === null ? null : (projects.get(task.projectId) ?? null),
		labels: resolved,
		dayKey,
		dayLabel: overdue ? "Overdue" : dayKey === null ? null : humanDayLabel(dayKey, currentDay),
		timeLabel: task.dueHasTime && due !== null ? clockLabel(due, timeZone) : null,
		overdue,
	};
}

/** A live row for Today: not completed, not archived, not a subtask (one
 *  level of subtasks lives under its parent, never in the day list). */
function isLiveRoot(task: Task): boolean {
	return task.completedAt === null && task.archivedAt === null && task.parentId === null;
}

/**
 * Build Today: `{ now, nowMore, next }` (design §8.3).
 * NOW = overdue + due today, capped; NEXT = the seven local days after
 * today, grouped by day. Undated, completed, archived and subtask rows are
 * deliberately absent.
 */
export function buildToday(tasks: readonly ViewTask[], options: TodayOptions): TodayModel {
	const timeZone = options.timeZone ?? VIEW_TIME_ZONE;
	const now = options.now;
	const cap = Math.max(0, Math.trunc(options.cap ?? 7));
	const projects = indexById(options.projects ?? []);
	const labels = indexById(options.labels ?? []);
	const todayKey = localDayKey(now, timeZone);
	const lastKey = shiftDayKey(todayKey, 7);

	const nowRows: TaskRow[] = [];
	const nextRows: TaskRow[] = [];
	for (const task of tasks) {
		if (!isLiveRoot(task) || task.dueAt === null) continue;
		const due = tryParseInstant(task.dueAt, timeZone);
		if (due === null) continue;
		const dayKey = localDayKey(due, timeZone);
		if (dayKey > lastKey) continue;
		const row = makeRow(task, due, dayKey, now, timeZone, todayKey, projects, labels);
		if (dayKey <= todayKey) nowRows.push(row);
		else nextRows.push(row);
	}

	nowRows.sort(compareRows);

	const byDay = new Map<string, TaskRow[]>();
	for (const row of nextRows) {
		const key = row.dayKey;
		if (key === null) continue;
		const bucket = byDay.get(key);
		if (bucket === undefined) byDay.set(key, [row]);
		else bucket.push(row);
	}
	const next: DayGroup[] = [...byDay.keys()]
		.sort()
		.map((key) => ({
			key,
			label: humanDayLabel(key, todayKey),
			tasks: (byDay.get(key) ?? []).sort(compareRows),
		}));

	return { now: nowRows.slice(0, cap), nowMore: nowRows.slice(cap), next };
}

/** The general row builder every list uses (a project list, a label view,
 *  the board): undated rows included, completed rows included when the
 *  caller hands them in. Sorted by (priority, due time, order). */
export interface TaskRowsOptions {
	now?: Date;
	timeZone?: string;
	projects?: readonly Project[];
	labels?: readonly Label[];
}

export function buildTaskRows(
	tasks: readonly ViewTask[],
	options: TaskRowsOptions = {},
): TaskRow[] {
	const timeZone = options.timeZone ?? VIEW_TIME_ZONE;
	const now = options.now ?? new Date();
	const projects = indexById(options.projects ?? []);
	const labels = indexById(options.labels ?? []);
	const todayKey = localDayKey(now, timeZone);
	return tasks
		.map((task) => {
			const due = task.dueAt === null ? null : tryParseInstant(task.dueAt, timeZone);
			if (task.dueAt !== null && due === null) return null;
			const dayKey = due === null ? null : localDayKey(due, timeZone);
			return makeRow(task, due, dayKey, now, timeZone, todayKey, projects, labels);
		})
		.filter((row): row is TaskRow => row !== null)
		.sort(compareRows);
}

// ---------------------------------------------------------------------------
// Reschedule — the overdue row's one-tap choices (design §8.3)
// ---------------------------------------------------------------------------

export type RescheduleChoice = "tomorrow" | "evening" | { day: string };

export interface ReschedulePatch {
	dueAt: string;
	dueHasTime: boolean;
	dueTimezone: string | null;
}

function timedInstant(dayKey: string, hour: number, minute: number, timeZone: string): string {
	const parts = parseDayKey(dayKey);
	if (parts === null) throw new Error(`Invalid local day: ${dayKey}`);
	return instantAt(timeZone, parts, { hour, minute, second: 0 }).toISOString();
}

/**
 * The patch a reschedule choice writes (design §8.3: tomorrow / next
 * evening / pick a day). A timed task keeps its clock time; an all-day task
 * stays all-day (local midnight, never 23:30 the evening before). "Next
 * evening" is 19:00 local — tonight while it is still ahead, else tomorrow.
 * Returns null for a malformed picked day.
 */
export function reschedulePatch(
	task: Pick<Task, "dueAt" | "dueHasTime">,
	choice: RescheduleChoice,
	now: Date = new Date(),
	timeZone = VIEW_TIME_ZONE,
): ReschedulePatch | null {
	const due = task.dueAt === null ? null : tryParseInstant(task.dueAt, timeZone);
	const baseClock = due === null ? null : zonedClock(due, timeZone);

	if (choice === "evening") {
		const clock = zonedClock(now, timeZone);
		const todayKey = localDayKey(now, timeZone);
		const dayKey = clock.hour < 19 ? todayKey : shiftDayKey(todayKey, 1);
		return {
			dueAt: timedInstant(dayKey, 19, 0, timeZone),
			dueHasTime: true,
			dueTimezone: timeZone,
		};
	}

	let dayKey: string;
	if (choice === "tomorrow") {
		dayKey = shiftDayKey(localDayKey(now, timeZone), 1);
	} else if (parseDayKey(choice.day) !== null) {
		dayKey = choice.day;
	} else {
		return null;
	}

	if (!task.dueHasTime) {
		return {
			dueAt: timedInstant(dayKey, 0, 0, timeZone),
			dueHasTime: false,
			dueTimezone: null,
		};
	}
	return {
		dueAt: timedInstant(dayKey, baseClock?.hour ?? 9, baseClock?.minute ?? 0, timeZone),
		dueHasTime: true,
		dueTimezone: timeZone,
	};
}

// ---------------------------------------------------------------------------
// Reminder human text (design §8.4: "30 min before", "at 17:00")
// ---------------------------------------------------------------------------

function humanDuration(minutes: number): string {
	const whole = Math.max(0, Math.round(minutes));
	if (whole < 60) return `${whole} min`;
	const hours = Math.floor(whole / 60);
	const rest = whole % 60;
	return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

function humanEvery(rule: ReturnType<typeof parseRule>): string {
	const units: Record<string, string> = {
		HOURLY: "hour",
		DAILY: "day",
		WEEKLY: "week",
		MONTHLY: "month",
		YEARLY: "year",
	};
	const unit = units[rule.freq] ?? "time";
	if (rule.interval <= 1) return `every ${unit}`;
	return `every ${rule.interval} ${unit}s`;
}

export interface ReminderTextOptions {
	now?: Date;
	timeZone?: string;
}

/** A reminder in the drawer's words — never a raw rule, never "offset". */
export function reminderHumanText(
	reminder: Reminder,
	options: ReminderTextOptions = {},
): string {
	const timeZone = options.timeZone ?? VIEW_TIME_ZONE;
	const now = options.now ?? new Date();
	switch (reminder.kind) {
		case "relative": {
			const offset = reminder.offsetMin ?? 0;
			if (offset === 0) return "at the due time";
			return `${humanDuration(offset)} before`;
		}
		case "absolute": {
			if (reminder.triggerAt === null) return "at a set time";
			const at = tryParseInstant(reminder.triggerAt, timeZone);
			if (at === null) return "at a set time";
			const clock = clockLabel(at, timeZone) ?? "";
			const dayKey = localDayKey(at, timeZone);
			const todayKey = localDayKey(now, timeZone);
			if (dayKey === todayKey) return `at ${clock}`;
			if (dayKey === shiftDayKey(todayKey, 1)) return `tomorrow at ${clock}`;
			return `on ${humanDayLabel(dayKey, todayKey)}, ${clock}`;
		}
		case "recurring": {
			if (reminder.rrule === null) return "recurring";
			try {
				return humanEvery(parseRule(reminder.rrule));
			} catch {
				return "recurring";
			}
		}
		case "location":
			return `at ${reminder.placeLabel ?? "a place"}`;
	}
}

// ---------------------------------------------------------------------------
// Saved views — the pure compiler the store deliberately leaves opaque
// ---------------------------------------------------------------------------

/** The config a saved task view may hold (design §8.4). Everything else in
 *  the stored JSON is dropped, so a corrupt view filters nothing odd. */
export interface TaskViewFilter {
	projectId: string | null | undefined;
	labelIds: string[];
	priorities: number[];
	/** ISO-8601 instants, inclusive. */
	dueFrom: string | null;
	dueTo: string | null;
	q: string;
	completed: boolean;
}

function stringArray(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.filter((row): row is string => typeof row === "string" && row !== "");
}

/** Validate a stored view config into a filter. Junk types are dropped, not
 *  thrown: the store keeps `config` opaque by design (segment 09's note). */
export function compileTaskView(config: Record<string, unknown>): TaskViewFilter {
	const projectRaw = config.projectId;
	const projectId =
		projectRaw === null
			? null
			: typeof projectRaw === "string" && projectRaw !== ""
				? projectRaw
				: undefined;
	const priorities = Array.isArray(config.priorities)
		? config.priorities.filter(
				(row): row is number =>
					typeof row === "number" && Number.isInteger(row) && row >= 1 && row <= 4,
			)
		: [];
	return {
		projectId,
		labelIds: stringArray(config.labelIds),
		priorities,
		dueFrom: typeof config.dueFrom === "string" && config.dueFrom !== "" ? config.dueFrom : null,
		dueTo: typeof config.dueTo === "string" && config.dueTo !== "" ? config.dueTo : null,
		q: typeof config.q === "string" ? config.q : "",
		completed: config.completed === true,
	};
}

/** Apply a compiled filter. Completed is exclusive: `true` shows only the
 *  done rows, `false` only the open ones (the default). */
export function applyTaskView(
	tasks: readonly ViewTask[],
	filter: TaskViewFilter,
): ViewTask[] {
	return tasks.filter((task) => {
		if (task.archivedAt !== null) return false;
		if (filter.completed) {
			if (task.completedAt === null) return false;
		} else if (task.completedAt !== null) {
			return false;
		}
		if (filter.projectId !== undefined && task.projectId !== filter.projectId) return false;
		if (filter.labelIds.length > 0) {
			const present = new Set(task.labelIds ?? []);
			if (!filter.labelIds.every((id) => present.has(id))) return false;
		}
		if (filter.priorities.length > 0 && !filter.priorities.includes(task.priority)) return false;
		if (filter.q !== "") {
			const needle = filter.q.toLowerCase();
			const haystack = `${task.title}\n${task.notes}`.toLowerCase();
			if (!haystack.includes(needle)) return false;
		}
		if (filter.dueFrom !== null || filter.dueTo !== null) {
			if (task.dueAt === null) return false;
			const due = Date.parse(task.dueAt);
			if (Number.isNaN(due)) return false;
			if (filter.dueFrom !== null) {
				const from = Date.parse(filter.dueFrom);
				if (!Number.isNaN(from) && due < from) return false;
			}
			if (filter.dueTo !== null) {
				const to = Date.parse(filter.dueTo);
				if (!Number.isNaN(to) && due > to) return false;
			}
		}
		return true;
	});
}

// ---------------------------------------------------------------------------
// The drawer's local day/clock fields — one conversion, two directions
// ---------------------------------------------------------------------------

export interface LocalDateTimeFields {
	/** `YYYY-MM-DD` in the context zone. */
	day: string;
	/** `HH:mm` in the context zone. */
	clock: string;
}

/** Split a stored instant into the drawer's local day + clock inputs. */
export function localDateTimeFields(
	iso: string | null,
	timeZone = VIEW_TIME_ZONE,
): LocalDateTimeFields | null {
	if (iso === null) return null;
	const instant = tryParseInstant(iso, timeZone);
	if (instant === null) return null;
	const clock = clockLabel(instant, timeZone);
	if (clock === null) return null;
	return { day: localDayKey(instant, timeZone), clock };
}

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** The instant a local day (and optional `HH:mm` clock) names. A null clock
 *  is local midnight — the all-day convention, never 23:30 the day before.
 *  Returns null for a malformed day or clock. */
export function localInstant(
	dayKey: string,
	clock: string | null = null,
	timeZone = VIEW_TIME_ZONE,
): string | null {
	const parts = parseDayKey(dayKey);
	if (parts === null) return null;
	let hour = 0;
	let minute = 0;
	if (clock !== null) {
		const match = CLOCK.exec(clock);
		if (match === null) return null;
		hour = Number(match[1]);
		minute = Number(match[2]);
	}
	return instantAt(timeZone, parts, { hour, minute, second: 0 }).toISOString();
}
