/**
 * NOTIFICATION COPY AND QUIET HOURS (segment 11, design §8.2, §11.3;
 * brief 11.2 and 11.4).
 *
 * PURE CORE: no clock, no IO — the timezone and the instant are arguments.
 * Two consumers share this module so the words and the quiet-hours rule can
 * never drift:
 *   • `src/server/waffle/notifications.ts` — the outbox row the host writes,
 *     and the schedule payload the phone schedules its local alarms from;
 *   • `src/server/waffle/scheduler.ts` — the tick that defers a quiet-hour
 *     fire to the end of the window.
 *
 * COPY: the notification's title is the task title, untouched (the phone
 * shows the task, not an app name). The body is one factual line — "Due Nov 1
 * at 17:00" (24-hour local time) or "Due Nov 1" for an all-day task. A task
 * with no due time has no body: the reminder itself is the fact.
 *
 * QUIET HOURS (design §11.3: "Quiet by default outside 07:00–23:00 unless
 * the reminder is P1"): a fire instant inside the local `[from, to)` window
 * defers to the window's end. The end is read from `Intl.DateTimeFormat`
 * parts in the context timezone, never from the host zone, and the window may
 * wrap midnight (23:00 → 07:00). Priority 1 is exempt only when the setting
 * says so (`p1Exempt`, factory true). A zero-length window (`from === to`) is
 * no window at all.
 */

import { zonedClock, instantAt, tryParseInstant } from "./recurrence.ts";

export interface ReminderCopy {
	/** The task title, verbatim. */
	title: string;
	/** One local-time line, or null when the task has no due time. */
	body: string | null;
}

export interface ReminderCopyInput {
	taskTitle: string;
	dueAt: string | null;
	dueHasTime: boolean;
	/** The context timezone (`Asia/Kuala_Lumpur` in the app). */
	timeZone: string;
}

const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
] as const;

function twoDigits(value: number): string {
	return value < 10 ? `0${value}` : String(value);
}

/** The one-line local due description; null when there is no due time. */
export function dueDescription(
	dueAt: string | null,
	dueHasTime: boolean,
	timeZone: string,
): string | null {
	if (dueAt === null) return null;
	const due = tryParseInstant(dueAt, timeZone);
	if (due === null) return null;
	const clock = zonedClock(due, timeZone);
	const date = `${MONTHS[clock.month - 1]} ${clock.day}`;
	return dueHasTime ? `Due ${date} at ${twoDigits(clock.hour)}:${twoDigits(clock.minute)}` : `Due ${date}`;
}

/** The title/body pair the outbox stores and the phone renders. */
export function reminderCopy(input: ReminderCopyInput): ReminderCopy {
	return {
		title: input.taskTitle,
		body: dueDescription(input.dueAt, input.dueHasTime, input.timeZone),
	};
}

// ---------------------------------------------------------------------------
// Quiet hours (design §11.3, brief 11.4)
// ---------------------------------------------------------------------------

export interface QuietHours {
	/** Local `HH:MM`. */
	from: string;
	/** Local `HH:MM`; the window end is EXCLUSIVE. */
	to: string;
	/** Priority-1 reminders ignore the window. */
	p1Exempt: boolean;
}

interface LocalTimeParts {
	hour: number;
	minute: number;
}

/** `HH:MM` → parts, or null when the stored value is not a real local time. */
function parseLocalTime(value: string): LocalTimeParts | null {
	const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
	if (match === null) return null;
	const hour = Number(match[1]);
	const minute = Number(match[2]);
	if (hour > 23 || minute > 59) return null;
	return { hour, minute };
}

/** Midnight of the following local day. */
function nextLocalDate(date: { year: number; month: number; day: number }): {
	year: number;
	month: number;
	day: number;
} {
	const stamp = new Date(Date.UTC(date.year, date.month - 1, date.day) + 86_400_000);
	return {
		year: stamp.getUTCFullYear(),
		month: stamp.getUTCMonth() + 1,
		day: stamp.getUTCDate(),
	};
}

/**
 * The instant the quiet-hours window containing `fireAt` ends, or null when
 * `fireAt` is outside the window (or the window is empty/invalid). The end is
 * EXCLUSIVE: 07:00 is not inside a 23:00–07:00 window.
 */
export function quietHoursEnd(
	fireAt: Date,
	quiet: QuietHours,
	timeZone: string,
): Date | null {
	const from = parseLocalTime(quiet.from);
	const to = parseLocalTime(quiet.to);
	if (from === null || to === null) return null;
	const fromMin = from.hour * 60 + from.minute;
	const toMin = to.hour * 60 + to.minute;
	if (fromMin === toMin) return null; // a zero-length window is no window

	const clock = zonedClock(fireAt, timeZone);
	const nowMin = clock.hour * 60 + clock.minute;
	const wraps = fromMin > toMin;
	const inside = wraps
		? nowMin >= fromMin || nowMin < toMin
		: nowMin >= fromMin && nowMin < toMin;
	if (!inside) return null;

	// A wrapping window whose start is behind us ends tomorrow; every other
	// inside instant ends later today.
	const day =
		wraps && nowMin >= fromMin
			? nextLocalDate({ year: clock.year, month: clock.month, day: clock.day })
			: { year: clock.year, month: clock.month, day: clock.day };
	return instantAt(timeZone, day, { hour: to.hour, minute: to.minute, second: 0 });
}

/**
 * Defer a fire instant to the quiet-hours window's end. P1 is exempt when
 * `quiet.p1Exempt` is on; every other priority waits for the window to close.
 * Outside the window the instant is returned unchanged (the identity case the
 * scheduler relies on to decide "fire now").
 */
export function deferForQuietHours(
	fireAt: Date,
	priority: 1 | 2 | 3 | 4,
	quiet: QuietHours,
	timeZone: string,
): Date {
	if (priority === 1 && quiet.p1Exempt) return fireAt;
	return quietHoursEnd(fireAt, quiet, timeZone) ?? fireAt;
}
