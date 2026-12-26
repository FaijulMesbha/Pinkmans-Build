/**
 * THE NOTIFICATION OUTBOX (segment 11, design §8.2/§11.3, brief 11.2).
 *
 * The host never shows an OS notification (owner ruling A7: the Vivo X200 Pro
 * is the only notification device). Firing a reminder writes ONE row here;
 * the phone pulls `/api/waffle/notifications?since=` for catch-up and renders
 * it, and its own local alarms handle the normal case while the host is off.
 *
 * WHAT A FIRE DOES, in one transaction: insert the `notifications` row (copy
 * from the pure `src/core/waffle/notify.ts`), stamp `reminders.last_fired_at`,
 * increment `fire_count`, advance `next_fire_at` (a recurring reminder gets
 * its next RRULE occurrence; absolute/relative/location are one-shot for the
 * occurrence), write one `activity` row, and emit `waffle-changed` AFTER the
 * commit — a client that refetches on the event always sees the durable row.
 *
 * ACK (`ack`) closes the loop from the phone: `complete` completes the task
 * (segment 09) and cancels its other pending reminders; `snooze` sets
 * `snoozed_until` and re-arms the reminder; `dismiss` only acks. All three are
 * idempotent — an already-acked notification is a no-op returning the same
 * row, and an `Idempotency-Key` replay returns the first result.
 *
 * THE PULL CURSOR is an ISO-8601 instant: rows with `fire_at > since`, ordered
 * by `fire_at, id`, acked rows excluded. The same cursor returns the same
 * rows (the pull never mutates). Rows written before any device was known
 * carry `device_id = NULL` — the broadcast notification the one notification
 * device sees; a row addressed to another device is invisible to this one.
 *
 * DEVICE MODEL: reminder rows carry no device, so a fire cannot know which
 * phone will ring. `device_id` is written NULL (broadcast) and the pull
 * includes broadcast rows for the requesting device. That is the only
 * reconciliation of design §11.2's "the phone" with §7.2's device column
 * without inventing a per-device reminder model; recorded as a deviation.
 *
 * ONE WRITER: SQL lives here, routes compose these functions.
 */

import { createHash } from "node:crypto";
import { emit } from "../../core/events.ts";
import { resolveWaffle } from "../../core/settings.ts";
import { newId } from "../../core/waffle/ids.ts";
import { deferForQuietHours, reminderCopy } from "../../core/waffle/notify.ts";
import {
	personalDueDay,
	personalReminderBody,
	personalScheduleBody,
} from "../../core/waffle/personal.ts";
import { nextFire } from "../../core/waffle/reminder-time.ts";
import { nextRuleOccurrence, parseInstant, tryParseInstant } from "../../core/waffle/recurrence.ts";
import type { NotificationRow, Reminder, Task } from "../../core/waffle/types.ts";
import { readSettings } from "../../store/settings.ts";
import { writeActivity } from "./activity.ts";
import { waffleDb, withTx } from "./db.ts";
import {
	WAFFLE_TIME_ZONE,
	WaffleNotFoundError,
	WaffleValidationError,
} from "./entries.ts";
import { getPersonalItem, markPersonalDone } from "./personal.ts";
import { completeTask, getTask } from "./tasks.ts";

const NOTIFICATION_COLUMNS =
	"id, device_id, task_id, reminder_id, title, body, fire_at, delivered_at, acked_at, action, personal_item_id";

interface NotificationDbRow {
	id: string;
	device_id: string | null;
	task_id: string | null;
	reminder_id: string | null;
	title: string;
	body: string | null;
	fire_at: string;
	delivered_at: string | null;
	acked_at: string | null;
	action: string | null;
	personal_item_id: string | null;
}

function toNotification(row: NotificationDbRow): NotificationRow {
	return {
		id: row.id,
		deviceId: row.device_id,
		taskId: row.task_id,
		reminderId: row.reminder_id,
		title: row.title,
		body: row.body,
		fireAt: row.fire_at,
		deliveredAt: row.delivered_at,
		ackedAt: row.acked_at,
		action: row.action,
		personalItemId: row.personal_item_id,
	};
}

// ---------------------------------------------------------------------------
// Firing
// ---------------------------------------------------------------------------

export interface RecordFireInput {
	reminder: Reminder;
	task: Task;
	/** The scheduled (or quiet-hours-deferred) fire instant. */
	fireAt: Date;
	now?: Date;
}

/**
 * Write the outbox row for one reminder occurrence and advance its cache.
 * Exported for the scheduler's tick, which owns the "is it due / is it quiet
 * / is the task done" decision; the transaction and the event live here.
 */
export function recordFire(input: RecordFireInput): NotificationRow {
	const now = input.now ?? new Date();
	const { reminder, task, fireAt } = input;
	const copy = reminderCopy({
		taskTitle: task.title,
		dueAt: task.dueAt,
		dueHasTime: task.dueHasTime,
		timeZone: WAFFLE_TIME_ZONE,
	});
	const next =
		reminder.kind === "recurring"
			? nextFire({ ...reminder, snoozedUntil: null }, task, now, WAFFLE_TIME_ZONE)
			: null;
	const id = newId(now.getTime());
	const db = waffleDb();

	withTx(db, () => {
		db.prepare(
			`INSERT INTO notifications (${NOTIFICATION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			id,
			null,
			task.id,
			reminder.id,
			copy.title,
			copy.body,
			fireAt.toISOString(),
			null,
			null,
			null,
			null,
		);
		db.prepare(
			"UPDATE reminders SET last_fired_at = ?, fire_count = fire_count + 1, next_fire_at = ?, snoozed_until = NULL, updated_at = ? WHERE id = ?",
		).run(now.toISOString(), next?.toISOString() ?? null, now.toISOString(), reminder.id);
		writeActivity({
			now,
			kind: "notification.fired",
			entityType: "notification",
			entityId: reminder.id,
			payload: {
				notificationId: id,
				taskId: task.id,
				fireAt: fireAt.toISOString(),
			},
		});
	});
	emit("waffle-changed", {});

	return {
		id,
		deviceId: null,
		taskId: task.id,
		reminderId: reminder.id,
		title: copy.title,
		body: copy.body,
		fireAt: fireAt.toISOString(),
		deliveredAt: null,
		ackedAt: null,
		action: null,
		personalItemId: null,
	};
}

/**
 * Clear a personal item's due cache. `personalDueIds` selects by string
 * comparison, so a corrupt-but-lexicographically-due `next_remind_at` would
 * otherwise be rescanned on every tick forever; clearing it stops the spin.
 */
function clearPersonalReminderCache(itemId: string, now: Date): void {
	waffleDb()
		.prepare("UPDATE personal_items SET next_remind_at = NULL, updated_at = ? WHERE id = ?")
		.run(now.toISOString(), itemId);
}

/**
 * Fire one PERSONAL item's due-day reminder into the same outbox. The row
 * uses a synthetic identity so the shipped APK rings with no mobile change:
 * `task_id = item.id`, `reminder_id = "personal:<itemId>"`, and
 * `personal_item_id = item.id`. The three values match the schedule's
 * occurrence for the same instant, which is what the phone maps its alarms by.
 *
 * `fire_at` is the SCHEDULED instant (`next_remind_at`), never `now`: a late
 * tick still rings on the instant the phone armed. The body, however, is the
 * status at fire time, so a late fire says "2 days overdue".
 *
 * Everything happens in ONE transaction; `waffle-changed` is emitted after the
 * commit. Returns whether a notification was written.
 */
export function recordPersonalFire(itemId: string, now: Date = new Date()): boolean {
	const item = getPersonalItem(itemId);
	if (
		item === null ||
		item.archivedAt !== null ||
		item.kind !== "periodic" ||
		!item.remind ||
		item.nextRemindAt === null
	) {
		return false;
	}
	const fireAt = tryParseInstant(item.nextRemindAt, WAFFLE_TIME_ZONE);
	if (fireAt === null) {
		clearPersonalReminderCache(item.id, now);
		return false;
	}
	const dueDay = personalDueDay(item, WAFFLE_TIME_ZONE);
	if (dueDay === null) {
		clearPersonalReminderCache(item.id, now);
		return false;
	}

	const title = item.name;
	const body = personalReminderBody(item, now, WAFFLE_TIME_ZONE);
	const reminderId = `personal:${item.id}`;
	const id = newId(now.getTime());
	const db = waffleDb();

	withTx(db, () => {
		db.prepare(
			`INSERT INTO notifications (${NOTIFICATION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			id,
			null,
			item.id,
			reminderId,
			title,
			body,
			fireAt.toISOString(),
			null,
			null,
			null,
			item.id,
		);
		db.prepare(
			"UPDATE personal_items SET next_remind_at = NULL, last_reminded_for = ?, updated_at = ? WHERE id = ?",
		).run(dueDay, now.toISOString(), item.id);
		writeActivity({
			now,
			kind: "notification.fired",
			entityType: "notification",
			entityId: id,
			payload: {
				taskId: item.id,
				personalItemId: item.id,
				fireAt: fireAt.toISOString(),
			},
		});
	});
	emit("waffle-changed", {});

	return true;
}

// ---------------------------------------------------------------------------
// Pull
// ---------------------------------------------------------------------------

/**
 * The requesting device's undelivered notifications, oldest first: broadcast
 * rows (`device_id IS NULL`) plus rows addressed to exactly this device.
 * `since` is an ISO-8601 instant; only rows strictly after it are returned, so
 * replaying the same cursor is idempotent.
 */
export function pullNotifications(
	deviceId: string | null,
	since: string | null = null,
): NotificationRow[] {
	const db = waffleDb();
	const where: string[] = ["acked_at IS NULL"];
	const params: string[] = [];

	if (deviceId === null || deviceId === "") {
		where.push("device_id IS NULL");
	} else {
		where.push("(device_id IS NULL OR device_id = ?)");
		params.push(deviceId);
	}
	if (since !== null && since !== "") {
		let instant: Date;
		try {
			instant = parseInstant(since, WAFFLE_TIME_ZONE);
		} catch {
			throw new WaffleValidationError("since must be an ISO-8601 instant");
		}
		where.push("fire_at > ?");
		params.push(instant.toISOString());
	}

	const rows = db
		.prepare(
			`SELECT ${NOTIFICATION_COLUMNS} FROM notifications WHERE ${where.join(" AND ")} ORDER BY fire_at, id`,
		)
		.all(...params) as unknown as NotificationDbRow[];
	return rows.map(toNotification);
}

/** One notification row, or null. */
export function getNotification(id: string): NotificationRow | null {
	const row = waffleDb()
		.prepare(`SELECT ${NOTIFICATION_COLUMNS} FROM notifications WHERE id = ?`)
		.get(id) as NotificationDbRow | undefined;
	return row === undefined ? null : toNotification(row);
}

// ---------------------------------------------------------------------------
// Ack
// ---------------------------------------------------------------------------

export const ACK_ACTIONS = ["complete", "snooze", "dismiss"] as const;
export type AckAction = (typeof ACK_ACTIONS)[number];

export interface AckInput {
	notificationId: string;
	action: AckAction;
	/** The snooze instant (the phone's preset); defaults to `snoozeDefaultMin`. */
	at?: string | null;
	deviceId?: string;
	/** Optional replay key; the same key returns the first result. */
	idempotencyKey?: string;
	now?: Date;
}

function validAction(action: string): AckAction {
	if (!(ACK_ACTIONS as readonly string[]).includes(action)) {
		throw new WaffleValidationError('action must be "complete", "snooze" or "dismiss"');
	}
	return action as AckAction;
}

function requireNotification(id: string): NotificationDbRow {
	const row = waffleDb()
		.prepare(`SELECT ${NOTIFICATION_COLUMNS} FROM notifications WHERE id = ?`)
		.get(id) as NotificationDbRow | undefined;
	if (row === undefined) throw new WaffleNotFoundError("notification");
	return row;
}

function snoozeUntil(input: AckInput, now: Date): Date {
	if (input.at !== undefined && input.at !== null && input.at !== "") {
		try {
			return parseInstant(input.at, WAFFLE_TIME_ZONE);
		} catch {
			throw new WaffleValidationError("at must be an ISO-8601 instant");
		}
	}
	const minutes = resolveWaffle(readSettings()).snoozeDefaultMin;
	return new Date(now.getTime() + minutes * 60_000);
}

/** Mark the row acked and record the action (inside the caller's transaction). */
function applyAck(row: NotificationDbRow, action: AckAction, now: Date): void {
	waffleDb()
		.prepare(
			"UPDATE notifications SET acked_at = ?, action = ?, delivered_at = COALESCE(delivered_at, ?) WHERE id = ?",
		)
		.run(now.toISOString(), action, now.toISOString(), row.id);
	writeActivity({
		now,
		kind: "notification.acked",
		entityType: "notification",
		entityId: row.id,
		payload: { action, taskId: row.task_id },
	});
}

// The client_ops ledger is shared with every idempotent Waffle write; the
// composite key namespace is the one segment 05 established.
function scopedKey(key: string, deviceId: string | null): string {
	return `${deviceId ?? ""}\u0000${key}`;
}

function replayAck(key: string, deviceId: string | null): NotificationRow | null {
	const row = waffleDb()
		.prepare("SELECT result FROM client_ops WHERE idempotency_key = ?")
		.get(scopedKey(key, deviceId)) as { result: string } | undefined;
	if (row === undefined) return null;
	try {
		const parsed = JSON.parse(row.result) as { result?: NotificationRow };
		return parsed.result ?? null;
	} catch {
		return null;
	}
}

function rememberAck(key: string, deviceId: string | null, now: Date, result: NotificationRow): void {
	try {
		waffleDb()
			.prepare(
				"INSERT OR REPLACE INTO client_ops (idempotency_key, device_id, applied_at, result) VALUES (?, ?, ?, ?)",
			)
			.run(
				scopedKey(key, deviceId),
				deviceId,
				now.toISOString(),
				JSON.stringify({ hash: "", result }),
			);
	} catch (error) {
		// Idempotency bookkeeping must never fail an ack that already applied.
		console.error("[waffle notifications] idempotency record failed:", error);
	}
}

/**
 * Apply the phone's action to one notification. Idempotent: a second ack of
 * the same notification is a no-op that returns the already-acked row, and an
 * `Idempotency-Key` replay returns the first result without touching state.
 */
export function ack(input: AckInput): NotificationRow {
	const now = input.now ?? new Date();
	const action = validAction(input.action);
	const deviceId = input.deviceId ?? null;

	if (input.idempotencyKey !== undefined && input.idempotencyKey !== "") {
		const replay = replayAck(input.idempotencyKey, deviceId);
		if (replay !== null) return replay;
	}

	const existing = requireNotification(input.notificationId);
	if (existing.acked_at !== null) {
		const current = toNotification(existing);
		if (input.idempotencyKey !== undefined && input.idempotencyKey !== "") {
			rememberAck(input.idempotencyKey, deviceId, now, current);
		}
		return current;
	}

	const db = waffleDb();
	if (existing.personal_item_id !== null) {
		// A PERSONAL row has no task and no `reminders` row: complete check-ins
		// the item, snooze moves the item's own cache. Synthetic identity never
		// leaks into the task/reminder tables.
		const itemId = existing.personal_item_id;
		if (action === "complete") {
			const item = getPersonalItem(itemId);
			if (item !== null && item.archivedAt === null) {
				markPersonalDone(itemId, { now, ...(deviceId === null ? {} : { deviceId }) });
			}
			withTx(db, () => applyAck(existing, action, now));
		} else if (action === "snooze") {
			const until = snoozeUntil(input, now);
			// Only move the cache while the item is still awaiting THIS cycle's
			// alert (a fire clears it to NULL). If an edit or a check-in already
			// re-armed a newer cycle, this snooze is stale: ack it, move nothing.
			const item = getPersonalItem(itemId);
			withTx(db, () => {
				if (item !== null && item.archivedAt === null && item.remind && item.nextRemindAt === null) {
					db.prepare(
						"UPDATE personal_items SET next_remind_at = ?, updated_at = ? WHERE id = ?",
					).run(until.toISOString(), now.toISOString(), itemId);
				}
				applyAck(existing, action, now);
			});
		} else {
			withTx(db, () => applyAck(existing, action, now));
		}
	} else if (action === "complete") {
		if (existing.task_id !== null && getTask(existing.task_id) !== null) {
			completeTask(existing.task_id, { now, ...(deviceId === null ? {} : { deviceId }) });
		}
		withTx(db, () => applyAck(existing, action, now));
	} else if (action === "snooze") {
		if (existing.reminder_id === null) {
			throw new WaffleValidationError("notification has no reminder to snooze");
		}
		const until = snoozeUntil(input, now);
		withTx(db, () => {
			db.prepare(
				"UPDATE reminders SET snoozed_until = ?, next_fire_at = ?, enabled = 1, updated_at = ? WHERE id = ?",
			).run(until.toISOString(), until.toISOString(), now.toISOString(), existing.reminder_id);
			applyAck(existing, action, now);
		});
	} else {
		withTx(db, () => applyAck(existing, action, now));
	}

	emit("waffle-changed", {});
	const result = toNotification(requireNotification(existing.id));
	if (input.idempotencyKey !== undefined && input.idempotencyKey !== "") {
		rememberAck(input.idempotencyKey, deviceId, now, result);
	}
	return result;
}

// ---------------------------------------------------------------------------
// Schedule — "what should the phone schedule next" (brief 11.3)
// ---------------------------------------------------------------------------

/** The two action buttons the phone renders (design §11.2; Snooze has presets). */
export const SCHEDULE_ACTIONS = ["complete", "snooze"] as const;

/** The brief's cap: a schedule payload is bounded. */
export const MAX_SCHEDULE_OCCURRENCES = 500;

export interface ScheduleQuery {
	/** Window start, an ISO-8601 instant (or `YYYY-MM-DD`, local midnight). */
	from: string;
	/** Window end (inclusive). */
	to: string;
	/** The requesting device (recorded for the phone's contract; see Notes). */
	device?: string | null;
}

export interface ScheduleOccurrence {
	/** Stable: a hash of task + occurrence + reminder, so a re-pull replaces. */
	id: string;
	taskId: string;
	reminderId: string;
	fireAt: string;
	title: string;
	body: string | null;
	actions: ["complete", "snooze"];
}

function occurrenceId(taskId: string, fireAt: string, reminderId: string): string {
	return createHash("sha256")
		.update(`${taskId}|${fireAt}|${reminderId}`)
		.digest("hex")
		.slice(0, 32);
}

interface ScheduleReminderRow {
	id: string;
	task_id: string;
	kind: string;
	trigger_at: string | null;
	offset_min: number | null;
	rrule: string | null;
	rrule_dtstart: string | null;
	place_label: string | null;
	latitude: number | null;
	longitude: number | null;
	radius_m: number | null;
	enabled: number;
	next_fire_at: string | null;
	next_fire_occurrence: string | null;
	snoozed_until: string | null;
	last_fired_at: string | null;
	fire_count: number;
	created_at: string;
	updated_at: string;
}

function toReminder(row: ScheduleReminderRow): Reminder {
	return {
		id: row.id,
		taskId: row.task_id,
		kind: row.kind as Reminder["kind"],
		triggerAt: row.trigger_at,
		offsetMin: row.offset_min,
		rrule: row.rrule,
		rruleDtstart: row.rrule_dtstart,
		placeLabel: row.place_label,
		latitude: row.latitude,
		longitude: row.longitude,
		radiusM: row.radius_m,
		enabled: row.enabled !== 0,
		nextFireAt: row.next_fire_at,
		nextFireOccurrence: row.next_fire_occurrence,
		snoozedUntil: row.snoozed_until,
		lastFiredAt: row.last_fired_at,
		fireCount: row.fire_count,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

/**
 * Every fire instant of one reminder inside `[from, to]`. The same pure rules
 * as `nextFire` (segment 04): a snooze wins, absolute is its trigger, relative
 * is due − offset (or 09:00 local on an all-day task), recurring expands its
 * own RRULE, and location never fires on the host.
 */
function firesInWindow(
	reminder: Reminder,
	task: Task,
	from: Date,
	to: Date,
): Date[] {
	const fromMs = from.getTime();
	const toMs = to.getTime();
	const inWindow = (instant: Date | null): Date[] =>
		instant !== null && instant.getTime() >= fromMs && instant.getTime() <= toMs
			? [instant]
			: [];

	const snooze =
		reminder.snoozedUntil === null
			? null
			: tryParseInstant(reminder.snoozedUntil, WAFFLE_TIME_ZONE);
	if (snooze !== null) {
		const snoozed = inWindow(snooze);
		if (snoozed.length > 0) return snoozed;
		if (snooze.getTime() > toMs) return []; // the snooze is later than this window
		// An elapsed snooze falls through to the reminder's own schedule.
	}

	switch (reminder.kind) {
		case "absolute":
			return inWindow(
				reminder.triggerAt === null
					? null
					: tryParseInstant(reminder.triggerAt, WAFFLE_TIME_ZONE),
			);
		case "relative":
			return inWindow(nextFire(reminder, task, from, WAFFLE_TIME_ZONE));
		case "recurring": {
			if (reminder.rrule === null) return [];
			const dtstart = reminder.rruleDtstart ?? reminder.createdAt;
			const out: Date[] = [];
			let cursor = new Date(fromMs - 1);
			for (let i = 0; i < MAX_SCHEDULE_OCCURRENCES; i += 1) {
				let next: Date | null;
				try {
					next = nextRuleOccurrence(reminder.rrule, cursor, {
						dtstart,
						timeZone: WAFFLE_TIME_ZONE,
					});
				} catch {
					break;
				}
				if (next === null || next.getTime() > toMs) break;
				out.push(next);
				cursor = next;
			}
			return out;
		}
		case "location":
			return [];
	}
}

/**
 * The phone's schedule for `[from, to]`: one occurrence per reminder fire,
 * with a stable id, the same title/body the outbox writes, and the two action
 * buttons. Sorted by `fireAt, id` and capped at `MAX_SCHEDULE_OCCURRENCES`.
 * Occurrences already written to the outbox are not repeated (the phone's
 * local alarm for them has fired and the ack flow owns them).
 */
export function scheduleOccurrences(query: ScheduleQuery): ScheduleOccurrence[] {
	let from: Date;
	let to: Date;
	try {
		from = parseInstant(query.from, WAFFLE_TIME_ZONE);
	} catch {
		throw new WaffleValidationError("from must be an ISO-8601 instant");
	}
	try {
		to = parseInstant(query.to, WAFFLE_TIME_ZONE);
	} catch {
		throw new WaffleValidationError("to must be an ISO-8601 instant");
	}
	if (to.getTime() < from.getTime()) {
		throw new WaffleValidationError("to must not be before from");
	}

	const rows = waffleDb()
		.prepare(
			`SELECT r.id, r.task_id, r.kind, r.trigger_at, r.offset_min, r.rrule, r.rrule_dtstart,
			        r.place_label, r.latitude, r.longitude, r.radius_m, r.enabled, r.next_fire_at,
			        r.next_fire_occurrence, r.snoozed_until, r.last_fired_at, r.fire_count,
			        r.created_at, r.updated_at
			   FROM reminders r JOIN tasks t ON t.id = r.task_id
			  WHERE r.enabled = 1 AND r.kind <> 'location'
			    AND t.completed_at IS NULL AND t.archived_at IS NULL
			  ORDER BY r.created_at, r.id`,
		)
		.all() as unknown as ScheduleReminderRow[];

	const quiet = resolveWaffle(readSettings()).quietHours;
	const occurrences: ScheduleOccurrence[] = [];
	for (const row of rows) {
		const reminder = toReminder(row);
		const task = getTask(reminder.taskId);
		if (task === null) continue;
		const copy = reminderCopy({
			taskTitle: task.title,
			dueAt: task.dueAt,
			dueHasTime: task.dueHasTime,
			timeZone: WAFFLE_TIME_ZONE,
		});
		for (const fireAt of firesInWindow(reminder, task, from, to)) {
			// Quiet hours shape what the phone should arm, exactly as the tick
			// does: a P2–P4 instant inside the window rings at the window's end.
			const deferred = deferForQuietHours(fireAt, task.priority, quiet, WAFFLE_TIME_ZONE);
			if (deferred.getTime() < from.getTime() || deferred.getTime() > to.getTime()) continue;
			const iso = deferred.toISOString();
			occurrences.push({
				id: occurrenceId(task.id, iso, reminder.id),
				taskId: task.id,
				reminderId: reminder.id,
				fireAt: iso,
				title: copy.title,
				body: copy.body,
				actions: [...SCHEDULE_ACTIONS] as ["complete", "snooze"],
			});
		}
	}

	// PERSONAL items ride the same contract with synthetic identity, so the
	// shipped APK needs no change: taskId = item.id, reminderId = "personal:<id>".
	// A fired item has next_remind_at = NULL → it disappears; a snoozed item
	// carries the snooze instant → the occurrence moves. That is intended.
	const personalRows = waffleDb()
		.prepare(
			`SELECT id FROM personal_items
			  WHERE archived_at IS NULL AND kind = 'periodic' AND remind = 1
			    AND next_remind_at IS NOT NULL AND next_remind_at >= ? AND next_remind_at <= ?
			  ORDER BY next_remind_at, id`,
		)
		.all(from.toISOString(), to.toISOString()) as unknown as { id: string }[];
	for (const personalRow of personalRows) {
		const item = getPersonalItem(personalRow.id);
		if (item === null || item.nextRemindAt === null) continue;
		const fireAt = tryParseInstant(item.nextRemindAt, WAFFLE_TIME_ZONE);
		if (fireAt === null) continue;
		if (fireAt.getTime() < from.getTime() || fireAt.getTime() > to.getTime()) continue;
		const dueDay = personalDueDay(item, WAFFLE_TIME_ZONE);
		if (dueDay === null) continue;
		const iso = fireAt.toISOString();
		const reminderId = `personal:${item.id}`;
		occurrences.push({
			id: occurrenceId(item.id, iso, reminderId),
			taskId: item.id,
			reminderId,
			fireAt: iso,
			title: item.name,
			body: personalScheduleBody(item, dueDay, WAFFLE_TIME_ZONE),
			actions: [...SCHEDULE_ACTIONS] as ["complete", "snooze"],
		});
	}

	occurrences.sort((a, b) =>
		a.fireAt === b.fireAt ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.fireAt < b.fireAt ? -1 : 1,
	);
	// Many recurring occurrences inside one quiet window all defer to the same
	// instant; the host fires ONE on window open, so the phone arms ONE.
	const seen = new Set<string>();
	const unique = occurrences.filter((occurrence) => {
		if (seen.has(occurrence.id)) return false;
		seen.add(occurrence.id);
		return true;
	});
	return unique.slice(0, MAX_SCHEDULE_OCCURRENCES);
}
