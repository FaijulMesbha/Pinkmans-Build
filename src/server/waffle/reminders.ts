/**
 * REMINDERS — the delivery rows of the task engine (segment 09, task 09.4,
 * design §7.2 `reminders`, §8.2).
 *
 * Four kinds: `absolute` (one instant), `relative` (an offset before the
 * task's due time), `recurring` (its own RRULE) and `location` (a phone
 * geofence; the host computes no fire time for it). Multiple reminders per
 * task are allowed.
 *
 * `next_fire_at` is a DENORMALISED CACHE and this module is the only place
 * that fills it on a reminder write: every create/update/snooze recomputes
 * it with the pure `nextFire` (segment 04) and the task it belongs to. The
 * scheduler (segment 11) only ever polls the column. A reminder whose task
 * is completed or archived is left without a fire time.
 *
 * AUTOMATIC REMINDERS live in `tasks.ts` because the trigger is a task
 * lifecycle event ("the first time a task receives a due time") and a
 * reminders→tasks import would otherwise cycle. The store here is the plain
 * CRUD the routes and the UI compose.
 *
 * Deleting a task deletes its reminders in code (tasks.ts), not only via a
 * foreign key. Every mutation writes one `activity` row and emits one
 * `waffle-changed`.
 */

import { emit } from "../../core/events.ts";
import { resolveWaffle } from "../../core/settings.ts";
import { newId } from "../../core/waffle/ids.ts";
import { parseInstant, parseRule } from "../../core/waffle/recurrence.ts";
import { nextFire } from "../../core/waffle/reminder-time.ts";
import type { Reminder, ReminderKind } from "../../core/waffle/types.ts";
import { readSettings } from "../../store/settings.ts";
import { writeActivity } from "./activity.ts";
import { waffleDb, withTx } from "./db.ts";
import {
	WAFFLE_TIME_ZONE,
	WaffleNotFoundError,
	WaffleValidationError,
} from "./entries.ts";
import { applyIdempotent, requestFingerprint } from "./idempotency.ts";
import { getTask, type WriteOptions } from "./tasks.ts";

/** Default geofence radius (design §8.2: `radius_m`, default 150). */
export const DEFAULT_LOCATION_RADIUS_M = 150;
/** A relative offset may reach one week before the due time. */
export const MAX_REMINDER_OFFSET_MIN = 10_080;
export const MAX_LOCATION_RADIUS_M = 10_000;

interface ReminderRow {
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

const REMINDER_COLUMNS =
	"id, task_id, kind, trigger_at, offset_min, rrule, rrule_dtstart, place_label, latitude, longitude, radius_m, enabled, next_fire_at, next_fire_occurrence, snoozed_until, last_fired_at, fire_count, created_at, updated_at";

function toReminder(row: ReminderRow): Reminder {
	return {
		id: row.id,
		taskId: row.task_id,
		kind: row.kind as ReminderKind,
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function runWrite<T>(
	key: string | undefined,
	deviceId: string | null,
	fingerprint: string,
	fn: () => T,
): T {
	return key === undefined || key === ""
		? withTx(waffleDb(), fn)
		: applyIdempotent(key, deviceId, fn, fingerprint);
}

function reminderRow(id: string): ReminderRow | undefined {
	return waffleDb().prepare(`SELECT ${REMINDER_COLUMNS} FROM reminders WHERE id = ?`).get(id) as
		| ReminderRow
		| undefined;
}

function requireReminder(id: string): ReminderRow {
	const row = reminderRow(id);
	if (row === undefined) throw new WaffleNotFoundError("reminder");
	return row;
}

function instant(value: string, field: string): string {
	try {
		return parseInstant(value, WAFFLE_TIME_ZONE).toISOString();
	} catch {
		throw new WaffleValidationError(`${field} must be an ISO-8601 instant`);
	}
}

const KINDS: readonly ReminderKind[] = ["absolute", "relative", "recurring", "location"];

function validKind(kind: string): ReminderKind {
	if (!KINDS.includes(kind as ReminderKind)) {
		throw new WaffleValidationError('kind must be "absolute", "relative", "recurring" or "location"');
	}
	return kind as ReminderKind;
}

function validOffset(value: number | null): number | null {
	if (value === null) return null;
	if (!Number.isInteger(value) || value < 0 || value > MAX_REMINDER_OFFSET_MIN) {
		throw new WaffleValidationError(
			`offsetMin must be an integer between 0 and ${MAX_REMINDER_OFFSET_MIN}`,
		);
	}
	return value;
}

function validCoordinate(value: number | null, field: string, limit: number): number | null {
	if (value === null) return null;
	if (!Number.isFinite(value) || Math.abs(value) > limit) {
		throw new WaffleValidationError(`${field} must be between -${limit} and ${limit}`);
	}
	return value;
}

/** The column record a reminder write starts from. */
interface ReminderColumns {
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
	snoozed_until: string | null;
}

function columnsFromRow(row: ReminderRow): ReminderColumns {
	return {
		task_id: row.task_id,
		kind: row.kind,
		trigger_at: row.trigger_at,
		offset_min: row.offset_min,
		rrule: row.rrule,
		rrule_dtstart: row.rrule_dtstart,
		place_label: row.place_label,
		latitude: row.latitude,
		longitude: row.longitude,
		radius_m: row.radius_m,
		enabled: row.enabled,
		snoozed_until: row.snoozed_until,
	};
}

/** A patch as the routes/UI send it. */
export interface ReminderPatch {
	kind?: ReminderKind;
	triggerAt?: string | null;
	offsetMin?: number | null;
	rrule?: string | null;
	rruleDtstart?: string | null;
	placeLabel?: string | null;
	latitude?: number | null;
	longitude?: number | null;
	radiusM?: number | null;
	enabled?: boolean;
	snoozedUntil?: string | null;
}

/** Apply a patch and validate the shape each kind requires. */
function applyPatch(columns: ReminderColumns, patch: ReminderPatch): ReminderColumns {
	const next = { ...columns };
	if (patch.kind !== undefined) next.kind = validKind(patch.kind);
	if (patch.triggerAt !== undefined) {
		next.trigger_at = patch.triggerAt === null ? null : instant(patch.triggerAt, "triggerAt");
	}
	if (patch.offsetMin !== undefined) next.offset_min = validOffset(patch.offsetMin);
	if (patch.rrule !== undefined) {
		if (patch.rrule === null || patch.rrule.trim() === "") {
			next.rrule = null;
		} else {
			try {
				parseRule(patch.rrule);
			} catch {
				throw new WaffleValidationError("rrule is not a supported RRULE");
			}
			next.rrule = patch.rrule;
		}
	}
	if (patch.rruleDtstart !== undefined) {
		next.rrule_dtstart = patch.rruleDtstart;
	}
	if (patch.placeLabel !== undefined) next.place_label = patch.placeLabel;
	if (patch.latitude !== undefined) next.latitude = validCoordinate(patch.latitude, "latitude", 90);
	if (patch.longitude !== undefined) next.longitude = validCoordinate(patch.longitude, "longitude", 180);
	if (patch.radiusM !== undefined) {
		if (patch.radiusM === null) {
			next.radius_m = null;
		} else if (
			!Number.isInteger(patch.radiusM) ||
			patch.radiusM < 1 ||
			patch.radiusM > MAX_LOCATION_RADIUS_M
		) {
			throw new WaffleValidationError(`radiusM must be an integer between 1 and ${MAX_LOCATION_RADIUS_M}`);
		} else {
			next.radius_m = patch.radiusM;
		}
	}
	if (patch.enabled !== undefined) next.enabled = patch.enabled ? 1 : 0;
	if (patch.snoozedUntil !== undefined) {
		next.snoozed_until =
			patch.snoozedUntil === null ? null : instant(patch.snoozedUntil, "snoozedUntil");
	}

	switch (next.kind) {
		case "absolute":
			if (next.trigger_at === null) throw new WaffleValidationError("an absolute reminder needs triggerAt");
			break;
		case "relative":
			if (next.offset_min === null) throw new WaffleValidationError("a relative reminder needs offsetMin");
			break;
		case "recurring":
			if (next.rrule === null) throw new WaffleValidationError("a recurring reminder needs rrule");
			break;
		case "location":
			if (next.latitude === null || next.longitude === null) {
				throw new WaffleValidationError("a location reminder needs latitude and longitude");
			}
			next.radius_m ??= DEFAULT_LOCATION_RADIUS_M;
			break;
	}
	return next;
}

// ---------------------------------------------------------------------------
// The denormalised fire time
// ---------------------------------------------------------------------------

/**
 * Recompute and store one reminder's `next_fire_at` / `next_fire_occurrence`.
 * A completed or archived task leaves the reminder without a fire time; a
 * location reminder has none on the host (the phone owns the geofence).
 */
export function refreshReminderNextFire(id: string, now: Date = new Date()): Reminder {
	const db = waffleDb();
	const row = requireReminder(id);
	const task = getTask(row.task_id);
	const reminder = toReminder(row);
	let next: Date | null = null;
	let occurrence: string | null = null;
	if (task !== null && task.completedAt === null && task.archivedAt === null) {
		next = nextFire(reminder, task, now, WAFFLE_TIME_ZONE);
		occurrence =
			reminder.kind === "relative"
				? task.dueAt
				: reminder.kind === "absolute"
					? reminder.triggerAt
					: (next?.toISOString() ?? null);
	}
	db.prepare(
		"UPDATE reminders SET next_fire_at = ?, next_fire_occurrence = ?, updated_at = ? WHERE id = ?",
	).run(next?.toISOString() ?? null, occurrence, now.toISOString(), id);
	return toReminder(requireReminder(id));
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export interface CreateReminderInput extends ReminderPatch {
	taskId: string;
	kind: ReminderKind;
	idempotencyKey?: string;
	deviceId?: string;
	now?: Date;
}

/** Create one reminder row (multiple reminders per task are allowed). */
export function createReminder(input: CreateReminderInput): Reminder {
	const now = input.now ?? new Date();
	const at = now.toISOString();
	const db = waffleDb();
	let changed = false;

	const reminder = runWrite(
		input.idempotencyKey,
		input.deviceId ?? null,
		requestFingerprint({ ...input, idempotencyKey: undefined, deviceId: undefined, now: undefined }),
		() => {
			const task = getTask(input.taskId);
			if (task === null) throw new WaffleNotFoundError("task");
			const columns = applyPatch(
				{
					task_id: input.taskId,
					kind: input.kind,
					trigger_at: null,
					offset_min: null,
					rrule: null,
					rrule_dtstart: null,
					place_label: null,
					latitude: null,
					longitude: null,
					radius_m: null,
					enabled: 1,
					snoozed_until: null,
				},
				{ ...input, kind: input.kind },
			);
			const id = newId(now.getTime());
			db.prepare(
				`INSERT INTO reminders (${REMINDER_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(
				id,
				columns.task_id,
				columns.kind,
				columns.trigger_at,
				columns.offset_min,
				columns.rrule,
				columns.rrule_dtstart,
				columns.place_label,
				columns.latitude,
				columns.longitude,
				columns.radius_m,
				columns.enabled,
				null,
				null,
				columns.snoozed_until,
				null,
				0,
				at,
				at,
			);
			writeActivity({
				now,
				kind: "reminder.created",
				entityType: "reminder",
				entityId: id,
				payload: { taskId: columns.task_id, kind: columns.kind },
			});
			changed = true;
			return refreshReminderNextFire(id, now);
		},
	);
	if (changed) emit("waffle-changed", {});
	return reminder;
}

/** Patch one reminder; every patch recomputes the fire time. */
export function updateReminder(id: string, patch: ReminderPatch, opts: WriteOptions = {}): Reminder {
	const now = opts.now ?? new Date();
	const at = now.toISOString();
	const db = waffleDb();
	let changed = false;

	const updated = runWrite(
		opts.idempotencyKey,
		opts.deviceId ?? null,
		requestFingerprint({ id, patch }),
		() => {
			const existing = requireReminder(id);
			if (Object.keys(patch).length === 0) return toReminder(existing);
			const columns = applyPatch(columnsFromRow(existing), patch);
			db.prepare(
				"UPDATE reminders SET kind = ?, trigger_at = ?, offset_min = ?, rrule = ?, rrule_dtstart = ?, place_label = ?, latitude = ?, longitude = ?, radius_m = ?, enabled = ?, snoozed_until = ?, updated_at = ? WHERE id = ?",
			).run(
				columns.kind,
				columns.trigger_at,
				columns.offset_min,
				columns.rrule,
				columns.rrule_dtstart,
				columns.place_label,
				columns.latitude,
				columns.longitude,
				columns.radius_m,
				columns.enabled,
				columns.snoozed_until,
				at,
				id,
			);
			writeActivity({
				now,
				kind: "reminder.updated",
				entityType: "reminder",
				entityId: id,
				payload: { fields: Object.keys(patch) },
			});
			changed = true;
			return refreshReminderNextFire(id, now);
		},
	);
	if (changed) emit("waffle-changed", {});
	return updated;
}

/** Remove one reminder row. */
export function deleteReminder(id: string, opts: WriteOptions = {}): void {
	const now = opts.now ?? new Date();
	const db = waffleDb();
	let changed = false;

	runWrite(opts.idempotencyKey, opts.deviceId ?? null, requestFingerprint({ id }), () => {
		requireReminder(id);
		db.prepare("DELETE FROM reminders WHERE id = ?").run(id);
		writeActivity({ now, kind: "reminder.deleted", entityType: "reminder", entityId: id, payload: {} });
		changed = true;
	});
	if (changed) emit("waffle-changed", {});
}

/** One reminder, if it exists. */
export function getReminder(id: string): Reminder | null {
	const row = reminderRow(id);
	return row === undefined ? null : toReminder(row);
}

export interface ListRemindersQuery {
	taskId?: string;
	enabled?: boolean;
}

/** Reminders for one task (or all), oldest first. */
export function listReminders(q: ListRemindersQuery = {}): Reminder[] {
	const where: string[] = [];
	const params: (string | number)[] = [];
	if (q.taskId !== undefined) {
		where.push("task_id = ?");
		params.push(q.taskId);
	}
	if (q.enabled !== undefined) {
		where.push("enabled = ?");
		params.push(q.enabled ? 1 : 0);
	}
	const rows = waffleDb()
		.prepare(
			`SELECT ${REMINDER_COLUMNS} FROM reminders ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at, id`,
		)
		.all(...params) as unknown as ReminderRow[];
	return rows.map(toReminder);
}

// ---------------------------------------------------------------------------
// Snooze — the route under /tasks/:id/snooze
// ---------------------------------------------------------------------------

export interface SnoozeTaskOptions extends WriteOptions {
	/** Minutes from now; defaults to settings.waffle.snoozeDefaultMin. */
	minutes?: number;
	/** An explicit instant instead of a relative one. */
	until?: string;
}

/**
 * Snooze every enabled reminder of one task: set `snoozed_until` and
 * re-arm (design §8.2 — snooze wins over the schedule). Returns how many
 * reminders were snoozed and the instant. One activity row, one event.
 */
export function snoozeTaskReminders(
	taskId: string,
	opts: SnoozeTaskOptions = {},
): { snoozed: number; until: string } {
	const now = opts.now ?? new Date();
	const task = getTask(taskId);
	if (task === null) throw new WaffleNotFoundError("task");

	let until: string;
	if (opts.until !== undefined) {
		until = instant(opts.until, "until");
	} else {
		const minutes = opts.minutes ?? resolveWaffle(readSettings()).snoozeDefaultMin;
		if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
			throw new WaffleValidationError("minutes must be an integer between 1 and 1440");
		}
		until = new Date(now.getTime() + minutes * 60_000).toISOString();
	}

	const db = waffleDb();
	let snoozed = 0;
	runWrite(opts.idempotencyKey, opts.deviceId ?? null, requestFingerprint({ taskId, until }), () => {
		const ids = (
			db.prepare("SELECT id FROM reminders WHERE task_id = ? AND enabled = 1").all(taskId) as unknown as {
				id: string;
			}[]
		).map((row) => row.id);
		for (const id of ids) {
			db.prepare("UPDATE reminders SET snoozed_until = ?, updated_at = ? WHERE id = ?").run(
				until,
				now.toISOString(),
				id,
			);
			refreshReminderNextFire(id, now);
		}
		snoozed = ids.length;
		if (snoozed > 0) {
			writeActivity({
				now,
				kind: "task.snoozed",
				entityType: "task",
				entityId: taskId,
				payload: { reminders: snoozed, until },
			});
		}
	});
	if (snoozed > 0) emit("waffle-changed", {});
	return { snoozed, until };
}
