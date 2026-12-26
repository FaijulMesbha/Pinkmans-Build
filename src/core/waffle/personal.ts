/**
 * PERSONAL — the owner-only tracker's pure model (design §8.3 tone).
 *
 * Two kinds, one calm voice. An `elapsed` item answers "how long since the
 * last check-in"; a `periodic` item answers "how long until the next one".
 * There are no streaks and no scolding here: "Done today", "1 day ago",
 * "Due in 3 days", "2 days overdue" — the model states the truth and stops.
 *
 * Pure by construction: the clock and the timezone are arguments, no IO, no
 * host zone. Every local calendar decision goes through the shared helpers
 * (`localDayKey`, `shiftDayKey`, `zonedDate`, `instantAt`), never
 * `new Date("2026-11-05")` or `setMonth`.
 *
 * The due day is a LOCAL DAY KEY (`YYYY-MM-DD`), not an instant: a periodic
 * item is due for the whole of that day. The reminder instant is the due
 * day's wall clock at `remindHour` in the pinned zone.
 */

import { instantAt, tryParseInstant } from "./recurrence.ts";
import type { PersonalItem } from "./types.ts";
import { localDayKey, shiftDayKey, VIEW_TIME_ZONE } from "./view-model.ts";

export type PersonalStatusKind = "never" | "elapsed" | "upcoming" | "due" | "overdue";

export interface PersonalStatus {
	kind: PersonalStatusKind;
	/** Whole local days since the last check-in (0 = today). */
	daysSince: number | null;
	/** Periodic: dueDay - today (0 today, negative overdue). */
	daysUntil: number | null;
	/** `YYYY-MM-DD` local. */
	dueDay: string | null;
	headline: string;
	detail: string | null;
}

export interface PersonalRow {
	item: PersonalItem;
	status: PersonalStatus;
}

export interface PersonalSections {
	due: PersonalRow[];
	upcoming: PersonalRow[];
	tracking: PersonalRow[];
	dueCount: number;
}

// ---------------------------------------------------------------------------
// Local-day arithmetic
// ---------------------------------------------------------------------------

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

function dayKeyMillis(dayKey: string): number | null {
	const match = DAY_KEY.exec(dayKey);
	if (match === null) return null;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const at = Date.UTC(year, month - 1, day);
	const probe = new Date(at);
	if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
		return null;
	}
	return at;
}

/** Whole local days from `from` to `to` (positive when `to` is later). */
export function daysBetweenDayKeys(from: string, to: string): number {
	const start = dayKeyMillis(from);
	const end = dayKeyMillis(to);
	if (start === null || end === null) return Number.NaN;
	return Math.round((end - start) / DAY_MS);
}

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

/** `every day` / `every week` / `every 2 weeks` / `every 3 days`. */
export function intervalLabel(days: number): string {
	if (days <= 1) return "every day";
	if (days % 7 === 0) {
		const weeks = days / 7;
		return weeks === 1 ? "every week" : `every ${weeks} weeks`;
	}
	return `every ${days} days`;
}

function capitalise(text: string): string {
	return text.length === 0 ? text : text.charAt(0).toUpperCase() + text.slice(1);
}

/** `today` / `yesterday` / `N days ago` — the elapsed phrase. */
function elapsedPhrase(days: number): string {
	if (days <= 0) return "today";
	if (days === 1) return "yesterday";
	return `${days} days ago`;
}

function pluralDays(days: number, unit: string): string {
	return `${days} ${unit}${days === 1 ? "" : "s"}`;
}

// ---------------------------------------------------------------------------
// The due day and the reminder instant
// ---------------------------------------------------------------------------

/** The local due day of a periodic item, or null (elapsed/no history/bad
 *  timestamp/no interval). */
export function personalDueDay(item: PersonalItem, timeZone = VIEW_TIME_ZONE): string | null {
	if (item.kind !== "periodic" || item.lastDoneAt === null || item.intervalDays === null) return null;
	const lastDone = tryParseInstant(item.lastDoneAt, timeZone);
	if (lastDone === null) return null;
	return shiftDayKey(localDayKey(lastDone, timeZone), item.intervalDays);
}

/**
 * The instant the due-day reminder fires: the due day at `remindHour` in the
 * pinned zone. Null when nothing should be armed (elapsed item, reminders
 * off, archived, no history, or an unusable timestamp).
 */
export function personalRemindAt(item: PersonalItem, timeZone = VIEW_TIME_ZONE): Date | null {
	if (item.kind !== "periodic" || !item.remind || item.archivedAt !== null) return null;
	const dueDay = personalDueDay(item, timeZone);
	if (dueDay === null) return null;
	const match = DAY_KEY.exec(dueDay);
	if (match === null) return null;
	return instantAt(
		timeZone,
		{ year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) },
		{ hour: item.remindHour, minute: 0, second: 0 },
	);
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

function neverStatus(item: PersonalItem): PersonalStatus {
	return {
		kind: "never",
		daysSince: null,
		daysUntil: null,
		dueDay: null,
		headline: "Not logged yet",
		detail:
			item.kind === "periodic" && item.intervalDays !== null
				? capitalise(intervalLabel(item.intervalDays))
				: null,
	};
}

/**
 * The row's line. `elapsed`: "Done today" / "1 day ago" / "N days ago".
 * `periodic`: "Due in N days" / "Due today" / "N days overdue", with
 * "Last done yesterday · every week" underneath. An unusable timestamp is
 * treated as no history, never as a crash.
 */
export function personalStatus(
	item: PersonalItem,
	now: Date,
	timeZone = VIEW_TIME_ZONE,
): PersonalStatus {
	const today = localDayKey(now, timeZone);
	const lastDone = item.lastDoneAt === null ? null : tryParseInstant(item.lastDoneAt, timeZone);
	if (lastDone === null) return neverStatus(item);
	const lastDoneDay = localDayKey(lastDone, timeZone);
	const daysSince = Math.max(0, daysBetweenDayKeys(lastDoneDay, today));

	if (item.kind === "elapsed") {
		const headline =
			daysSince === 0
				? "Done today"
				: daysSince === 1
					? "1 day ago"
					: `${daysSince} days ago`;
		return {
			kind: "elapsed",
			daysSince,
			daysUntil: null,
			dueDay: null,
			headline,
			detail: null,
		};
	}

	const dueDay = personalDueDay(item, timeZone);
	if (dueDay === null) return neverStatus(item);
	const daysUntil = daysBetweenDayKeys(today, dueDay);
	const kind: PersonalStatusKind = daysUntil > 0 ? "upcoming" : daysUntil === 0 ? "due" : "overdue";
	const headline =
		daysUntil > 0
			? `Due in ${pluralDays(daysUntil, "day")}`
			: daysUntil === 0
				? "Due today"
				: pluralDays(-daysUntil, "day") + " overdue";
	const interval = item.intervalDays === null ? "" : intervalLabel(item.intervalDays);
	return {
		kind,
		daysSince,
		daysUntil,
		dueDay,
		headline,
		detail: `Last done ${elapsedPhrase(daysSince)}${interval === "" ? "" : ` · ${interval}`}`,
	};
}

// ---------------------------------------------------------------------------
// Reminder copy
// ---------------------------------------------------------------------------

/**
 * The notification body of a due-day fire (status at fire time):
 * "Due today · last done 7 days ago", "2 days overdue · last done 9 days ago".
 * One line, no scolding.
 */
export function personalReminderBody(
	item: PersonalItem,
	now: Date,
	timeZone = VIEW_TIME_ZONE,
): string {
	const status = personalStatus(item, now, timeZone);
	const suffix =
		status.daysSince !== null
			? `last done ${elapsedPhrase(status.daysSince)}`
			: item.intervalDays !== null
				? intervalLabel(item.intervalDays)
				: "not logged yet";
	return `${status.headline} · ${suffix}`;
}

/**
 * The STATIC body of a pre-armed alarm — never "today"/"tomorrow", so an
 * alarm scheduled days ahead still reads correctly: "Due Fri 6 Nov · every
 * week". The day is formatted in UTC on a UTC noon of the day key, exactly
 * like `humanDayLabel`.
 */
export function personalScheduleBody(
	item: PersonalItem,
	dueDay: string,
	_timeZone = VIEW_TIME_ZONE,
): string {
	const match = DAY_KEY.exec(dueDay);
	let label = dueDay;
	if (match !== null) {
		const at = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
		label = new Intl.DateTimeFormat("en-GB", {
			timeZone: "UTC",
			weekday: "short",
			day: "numeric",
			month: "short",
		}).format(at);
	}
	const interval = item.intervalDays === null ? "" : ` · ${intervalLabel(item.intervalDays)}`;
	return `Due ${label}${interval}`;
}

// ---------------------------------------------------------------------------
// Sections — the Personal page's three groups
// ---------------------------------------------------------------------------

function lastDoneMillis(item: PersonalItem, timeZone: string): number | null {
	if (item.lastDoneAt === null) return null;
	const instant = tryParseInstant(item.lastDoneAt, timeZone);
	return instant === null ? null : instant.getTime();
}

function byDaysUntilThenName(a: PersonalRow, b: PersonalRow): number {
	const byDays = (a.status.daysUntil ?? 0) - (b.status.daysUntil ?? 0);
	if (byDays !== 0) return byDays;
	return a.item.name.localeCompare(b.item.name);
}

/**
 * Split the active items into the page's groups. `due` = periodic with
 * history and daysUntil <= 0 (soonest/most overdue first, then name);
 * `upcoming` = periodic with history and daysUntil > 0 (soonest first);
 * `tracking` = elapsed items plus periodic without history (most recently
 * done first, never-logged last, then name). Archived rows are skipped even
 * when a caller hands them in.
 */
export function buildPersonalSections(
	items: readonly PersonalItem[],
	now: Date,
	timeZone = VIEW_TIME_ZONE,
): PersonalSections {
	const due: PersonalRow[] = [];
	const upcoming: PersonalRow[] = [];
	const tracking: PersonalRow[] = [];

	for (const item of items) {
		if (item.archivedAt !== null) continue;
		const status = personalStatus(item, now, timeZone);
		const row: PersonalRow = { item, status };
		if (status.kind === "due" || status.kind === "overdue") {
			due.push(row);
		} else if (status.kind === "upcoming") {
			upcoming.push(row);
		} else if (status.kind === "never" && item.kind === "periodic") {
			tracking.push(row);
		} else {
			// Elapsed items always track; a periodic item whose history is
			// unreadable behaves like "never" and tracks too.
			tracking.push(row);
		}
	}

	due.sort(byDaysUntilThenName);
	upcoming.sort(byDaysUntilThenName);
	tracking.sort((a, b) => {
		const aDone = lastDoneMillis(a.item, timeZone);
		const bDone = lastDoneMillis(b.item, timeZone);
		if (aDone !== null && bDone !== null) {
			const byDone = bDone - aDone;
			if (byDone !== 0) return byDone;
		} else if (aDone !== null) {
			return -1;
		} else if (bDone !== null) {
			return 1;
		}
		return a.item.name.localeCompare(b.item.name);
	});

	return { due, upcoming, tracking, dueCount: due.length };
}
