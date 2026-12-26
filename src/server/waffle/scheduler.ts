/**
 * THE SCHEDULER (segment 11, design §8.2, brief 11.1).
 *
 * The host has exactly ONE timer in the app: this module. Every 15 s it reads
 * `reminders WHERE enabled = 1 AND next_fire_at <= now` — the partial index
 * from design §7.2 makes that index-only — fires each due reminder exactly
 * once, and moves the denormalised cache forward.
 *
 * THE CACHE IS DENORMALISED ON PURPOSE. `next_fire_at` is written by segment
 * 09 on every write that could move it; `recomputeReminder` here is the
 * scheduler's own refresh (boot backfill, and the guard that an
 * already-fired occurrence is never re-armed by a stale cache).
 *
 * SINGLETON: Next compiles every route (and the instrumentation hook) as its
 * own module entry, so module-level state forks. The timer lives on
 * globalThis — the same discipline as src/server/waffle/db.ts and the event
 * bus — and `startScheduler` is idempotent. The timer is `unref()`ed so a
 * test process (or the Electron shell) exits without `stopScheduler`.
 *
 * FIRING writes one `notifications` row and emits `waffle-changed` (design
 * §8.2): the host never shows an OS notification; the phone's outbox renders
 * them. A fire that throws (a vanished task, a row that cannot be parsed)
 * logs and DISABLES that reminder — the scheduler must never spin on a bad
 * row.
 *
 * No clock is read except the argument: every entry point takes `now`.
 */

import { deferForQuietHours } from "../../core/waffle/notify.ts";
import { nextFire } from "../../core/waffle/reminder-time.ts";
import { tryParseInstant } from "../../core/waffle/recurrence.ts";
import type { Reminder, Task } from "../../core/waffle/types.ts";
import { readSettings } from "../../store/settings.ts";
import { resolveWaffle } from "../../core/settings.ts";
import { waffleDb } from "./db.ts";
import { WAFFLE_TIME_ZONE } from "./entries.ts";
import { recordFire, recordPersonalFire } from "./notifications.ts";
import { personalDueIds } from "./personal.ts";
import { getReminder } from "./reminders.ts";
import { getTask } from "./tasks.ts";

/** The design's poll interval (design §8.2: "every 15 s"). */
export const DEFAULT_SCHEDULER_INTERVAL_MS = 15_000;

interface DueRow {
	id: string;
}

/** Process-wide timer state (see the module doc: routes fork module state). */
interface SchedulerState {
	timer: ReturnType<typeof setInterval> | null;
	intervalMs: number | null;
	/** Re-entrancy guard: a slow tick must not overlap the next interval. */
	ticking: boolean;
}

const globals = globalThis as { __lhWaffleScheduler?: SchedulerState };

function state(): SchedulerState {
	return (globals.__lhWaffleScheduler ??= { timer: null, intervalMs: null, ticking: false });
}

// ---------------------------------------------------------------------------
// The denormalised fire-time cache
// ---------------------------------------------------------------------------

/**
 * Recompute and store one reminder's `next_fire_at` / `next_fire_occurrence`
 * from the pure `nextFire` (segment 04) and the task it belongs to.
 *
 * A disabled reminder, a completed/archived task and a location reminder have
 * no host fire time. An occurrence at or before `last_fired_at` is never
 * re-armed: the cache can be stale after a fire, and a second tick must not
 * repeat yesterday's reminder.
 */
export function recomputeReminder(id: string, now: Date = new Date()): void {
	const reminder = getReminder(id);
	if (reminder === null) return;
	const task = getTask(reminder.taskId);
	const db = waffleDb();

	let next: Date | null = null;
	if (
		reminder.enabled &&
		task !== null &&
		task.completedAt === null &&
		task.archivedAt === null
	) {
		next = nextFire(reminder, task, now, WAFFLE_TIME_ZONE);
	}
	const lastFired =
		reminder.lastFiredAt === null
			? null
			: tryParseInstant(reminder.lastFiredAt, WAFFLE_TIME_ZONE);
	if (next !== null && lastFired !== null && next.getTime() <= lastFired.getTime()) {
		next = null;
	}

	const nextIso = next?.toISOString() ?? null;
	const occurrence =
		reminder.kind === "relative"
			? (task?.dueAt ?? null)
			: reminder.kind === "absolute"
				? reminder.triggerAt
				: nextIso;

	db.prepare(
		"UPDATE reminders SET next_fire_at = ?, next_fire_occurrence = ?, updated_at = ? WHERE id = ?",
	).run(nextIso, occurrence, now.toISOString(), id);
}

/**
 * Boot backfill (brief 11.1: "at boot for every reminder whose
 * `next_fire_at` is null"). Only enabled reminders of live tasks need a fire
 * time; completed/archived rows are deliberately left empty.
 */
export function recomputeMissingReminders(now: Date = new Date()): number {
	const rows = waffleDb()
		.prepare(
			`SELECT r.id FROM reminders r JOIN tasks t ON t.id = r.task_id
			  WHERE r.enabled = 1 AND r.next_fire_at IS NULL AND r.kind <> 'location'
			    AND t.completed_at IS NULL AND t.archived_at IS NULL`,
		)
		.all() as unknown as DueRow[];
	for (const row of rows) recomputeReminder(row.id, now);
	return rows.length;
}

// ---------------------------------------------------------------------------
// Firing
// ---------------------------------------------------------------------------

function disableReminder(id: string, now: Date): void {
	waffleDb()
		.prepare("UPDATE reminders SET enabled = 0, next_fire_at = NULL, updated_at = ? WHERE id = ?")
		.run(now.toISOString(), id);
}

function cancelReminder(id: string, now: Date): void {
	waffleDb()
		.prepare("UPDATE reminders SET next_fire_at = NULL, updated_at = ? WHERE id = ?")
		.run(now.toISOString(), id);
}

/** Clear a personal item's due cache (the "never spin" fallback). */
function cancelPersonalReminder(id: string, now: Date): void {
	waffleDb()
		.prepare("UPDATE personal_items SET next_remind_at = NULL, updated_at = ? WHERE id = ?")
		.run(now.toISOString(), id);
}

/**
 * Fire one reminder: guard the task/cache, then let the outbox write the row,
 * stamp `last_fired_at`/`fire_count`, advance the cache and emit
 * `waffle-changed` in one transaction. Returns whether a notification was
 * written.
 */
export function fireReminder(id: string, now: Date = new Date()): boolean {
	const reminder = getReminder(id);
	if (reminder === null || !reminder.enabled || reminder.nextFireAt === null) return false;

	const task = getTask(reminder.taskId);
	if (task === null) {
		disableReminder(id, now);
		return false;
	}
	if (task.completedAt !== null || task.archivedAt !== null) {
		// Design §8.2: complete cancels every pending reminder for the occurrence.
		cancelReminder(id, now);
		return false;
	}
	const fireAt = tryParseInstant(reminder.nextFireAt, WAFFLE_TIME_ZONE);
	if (fireAt === null) {
		disableReminder(id, now);
		return false;
	}
	const lastFired =
		reminder.lastFiredAt === null
			? null
			: tryParseInstant(reminder.lastFiredAt, WAFFLE_TIME_ZONE);
	if (lastFired !== null && fireAt.getTime() <= lastFired.getTime()) {
		// A stale cache re-armed an occurrence that already fired.
		recomputeReminder(id, now);
		return false;
	}

	// Quiet hours (design §11.3, brief 11.4): a P2–P4 fire inside the window
	// waits for the window's end; the row is written THEN, never now. P1 is
	// exempt only while the setting says so. If the host was down past the
	// window's end, the reminder fires immediately with the deferred instant
	// as its logical fire time (one row, never a duplicate at window open).
	const quiet = resolveWaffle(readSettings()).quietHours;
	const actual = deferForQuietHours(fireAt, task.priority, quiet, WAFFLE_TIME_ZONE);
	if (actual.getTime() > now.getTime()) {
		waffleDb()
			.prepare("UPDATE reminders SET next_fire_at = ?, updated_at = ? WHERE id = ?")
			.run(actual.toISOString(), now.toISOString(), id);
		return false;
	}

	recordFire({ reminder, task, fireAt: actual, now });
	return true;
}

/**
 * The tick: fire every enabled reminder whose cache is due. Returns the
 * number of notifications written. The clock is the argument; tests call
 * this directly with a fake instant.
 */
export function tick(now: Date = new Date()): number {
	const due = waffleDb()
		.prepare(
			`SELECT id FROM reminders
			  WHERE enabled = 1 AND next_fire_at IS NOT NULL AND next_fire_at <= ?
			  ORDER BY next_fire_at, id`,
		)
		.all(now.toISOString()) as unknown as DueRow[];

	let fired = 0;
	for (const row of due) {
		try {
			if (fireReminder(row.id, now)) fired += 1;
		} catch (error) {
			console.error(
				`[waffle scheduler] reminder ${row.id} failed to fire; disabling it:`,
				error,
			);
			try {
				disableReminder(row.id, now);
			} catch {
				// A disable that also fails must not take the tick down.
			}
		}
	}

	// PERSONAL due-day reminders ride the same outbox. No quiet-hours deferral:
	// the hour is an explicit per-item choice. The one timer above covers them.
	for (const id of personalDueIds(now)) {
		try {
			if (recordPersonalFire(id, now)) fired += 1;
		} catch (error) {
			console.error(
				`[waffle scheduler] personal item ${id} failed to fire; clearing its reminder:`,
				error,
			);
			try {
				cancelPersonalReminder(id, now);
			} catch {
				// A clearing that also fails must not take the tick down.
			}
		}
	}
	return fired;
}

// ---------------------------------------------------------------------------
// The one timer
// ---------------------------------------------------------------------------

/**
 * Start the host's single scheduler timer. Idempotent: a second call leaves
 * the running timer (and its interval) untouched. On the first call the boot
 * backfill fills every NULL fire time before the first tick.
 */
export function startScheduler(opts: { intervalMs?: number } = {}): void {
	const current = state();
	if (current.timer !== null) return;

	const intervalMs = opts.intervalMs ?? DEFAULT_SCHEDULER_INTERVAL_MS;
	if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) {
		throw new Error("startScheduler: intervalMs must be a positive integer");
	}

	try {
		recomputeMissingReminders(new Date());
	} catch (error) {
		// A boot backfill must never stop the timer from becoming available.
		console.error("[waffle scheduler] boot recompute failed:", error);
	}

	const timer = setInterval(() => {
		if (current.ticking) return;
		current.ticking = true;
		try {
			tick(new Date());
		} catch (error) {
			console.error("[waffle scheduler] tick failed:", error);
		} finally {
			current.ticking = false;
		}
	}, intervalMs);
	// Tests and the Electron shell must be able to exit with a live timer.
	timer.unref?.();
	current.timer = timer;
	current.intervalMs = intervalMs;
}

/** Stop the timer (idempotent; the boot backfill is unaffected). */
export function stopScheduler(): void {
	const current = state();
	if (current.timer !== null) clearInterval(current.timer);
	current.timer = null;
	current.intervalMs = null;
	current.ticking = false;
}

/** Whether the process has a scheduler timer, and at what interval. */
export function schedulerStatus(): { running: boolean; intervalMs: number | null } {
	const current = state();
	return { running: current.timer !== null, intervalMs: current.intervalMs };
}
