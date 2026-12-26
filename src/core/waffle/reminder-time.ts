/**
 * Waffle core — "when does this reminder fire next" (design §8.2, R1).
 *
 * `nextFire` is the only place reminder time is computed (plan self-review):
 * the scheduler stores its answer in `reminders.next_fire_at`, the phone pulls
 * the same instants and arms local alarms. It is pure — the clock (`after`)
 * and the timezone are arguments, never the host's.
 *
 * Precedence (segment brief 04.4):
 *   disabled                     → null
 *   snoozed_until in the future  → the snooze instant (wins over everything)
 *   absolute                     → the trigger instant
 *   relative                     → due − offset_min (null without a due time)
 *   recurring                    → the reminder's own RRULE, from `after`
 *   location                     → null on the host (the phone owns geofences)
 *
 * All-day tasks: a relative reminder fires at 09:00 local on the due date, not
 * 23:30 the previous day. A task due all day has no time of day to subtract
 * from, so the automatic offset (R1, 30 min) would otherwise land the evening
 * before (segment brief 04.4; pinned in tests/waffle-reminder-time.test.ts).
 */

import type { Reminder, Task } from "./types.ts";
import { instantAt, nextRuleOccurrence, tryParseInstant, zonedDate } from "./recurrence.ts";

/** The host's all-day reminder time: 09:00 in the context timezone. */
const ALL_DAY_HOUR = 9;

/**
 * The next fire time of `reminder`, or null when it should never fire again.
 * `after` is the reference instant (the scheduler's now, or a snooze check).
 */
export function nextFire(
	reminder: Reminder,
	task: Task | null,
	after: Date,
	timeZone: string,
): Date | null {
	if (!reminder.enabled) return null;

	if (reminder.snoozedUntil !== null) {
		const snooze = tryParseInstant(reminder.snoozedUntil, timeZone);
		// "Wins over everything when it is in the future."
		if (snooze !== null && snooze.getTime() > after.getTime()) return snooze;
	}

	switch (reminder.kind) {
		case "absolute": {
			if (reminder.triggerAt === null) return null;
			return tryParseInstant(reminder.triggerAt, timeZone);
		}
		case "relative": {
			if (task === null || task.dueAt === null) return null;
			const due = tryParseInstant(task.dueAt, timeZone);
			if (due === null) return null;
			if (!task.dueHasTime) {
				// The due date's local 09:00 — never 00:00, never the evening before.
				const day = zonedDate(due, timeZone);
				return instantAt(timeZone, day, { hour: ALL_DAY_HOUR, minute: 0, second: 0 });
			}
			const offset = reminder.offsetMin ?? 0;
			return new Date(due.getTime() - offset * 60_000);
		}
		case "recurring": {
			if (reminder.rrule === null) return null;
			const dtstart = reminder.rruleDtstart ?? reminder.createdAt;
			try {
				return nextRuleOccurrence(reminder.rrule, after, { dtstart, timeZone });
			} catch {
				// A stored rule this build cannot expand must not take the
				// scheduler down; it simply has no next fire.
				return null;
			}
		}
		case "location":
			// The phone registers a geofence per reminder; the host has none.
			return null;
	}
}
