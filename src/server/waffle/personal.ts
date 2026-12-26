/**
 * PERSONAL — the owner-only tracker's store (migration 4).
 *
 * This module owns the `personal_items` / `personal_events` WRITES and the
 * recompute rule for the denormalised `next_remind_at` cache. It does not own
 * every statement over those tables: the scheduler/outbox (`notifications.ts`)
 * updates `next_remind_at` and `last_reminded_for` in its OWN transaction when
 * a reminder fires or is snoozed, exactly like the task engine's scheduler
 * maintains `reminders.next_fire_at`. Routes never contain SQL either way.
 *
 * WHY SEPARATE FROM TASKS: a personal item is not a task (see migration 4's
 * note). A check-in is an append-only event; `personal_items.last_done_at`
 * is the MAX of those events, so an undo can restore the previous one.
 *
 * `next_remind_at` is a DENORMALISED CACHE. Every write that could move the
 * due day (kind/interval/remind/hour, a check-in, an undo, a delete,
 * archive/unarchive) calls `recomputePersonalReminder`; a rename or a note
 * edit must NOT re-arm, or a stale phone alarm would re-appear. The
 * `last_reminded_for` guard keeps an edit from re-announcing a cycle that
 * already fired.
 *
 * Every mutation writes one `activity` row and emits exactly one
 * `waffle-changed` AFTER the commit — never on an idempotent replay.
 */

import { emit } from "../../core/events.ts";
import { newId } from "../../core/waffle/ids.ts";
import { personalDueDay, personalRemindAt } from "../../core/waffle/personal.ts";
import { parseInstant } from "../../core/waffle/recurrence.ts";
import type { PersonalEvent, PersonalItem, PersonalKind } from "../../core/waffle/types.ts";
import { writeActivity } from "./activity.ts";
import { waffleDb, withTx } from "./db.ts";
import { WAFFLE_TIME_ZONE, WaffleNotFoundError, WaffleValidationError } from "./entries.ts";
import { applyIdempotent, requestFingerprint } from "./idempotency.ts";

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

interface PersonalItemRow {
	id: string;
	name: string;
	note: string;
	kind: string;
	interval_days: number | null;
	remind: number;
	remind_hour: number;
	last_done_at: string | null;
	next_remind_at: string | null;
	last_reminded_for: string | null;
	archived_at: string | null;
	created_at: string;
	updated_at: string;
	done_count?: number;
}

interface PersonalEventRow {
	id: string;
	item_id: string;
	done_at: string;
	note: string | null;
	device_id: string | null;
	created_at: string;
}

const ITEM_SELECT = `SELECT p.id, p.name, p.note, p.kind, p.interval_days, p.remind, p.remind_hour,
	p.last_done_at, p.next_remind_at, p.last_reminded_for, p.archived_at, p.created_at, p.updated_at,
	(SELECT COUNT(*) FROM personal_events e WHERE e.item_id = p.id) AS done_count
	FROM personal_items p`;

const EVENT_COLUMNS = "id, item_id, done_at, note, device_id, created_at";

function toItem(row: PersonalItemRow): PersonalItem {
	return {
		id: row.id,
		name: row.name,
		note: row.note,
		kind: row.kind as PersonalKind,
		intervalDays: row.interval_days,
		remind: row.remind !== 0,
		remindHour: row.remind_hour,
		lastDoneAt: row.last_done_at,
		doneCount: row.done_count ?? 0,
		nextRemindAt: row.next_remind_at,
		archivedAt: row.archived_at,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function toEvent(row: PersonalEventRow): PersonalEvent {
	return {
		id: row.id,
		itemId: row.item_id,
		doneAt: row.done_at,
		note: row.note,
		deviceId: row.device_id,
		createdAt: row.created_at,
	};
}

// ---------------------------------------------------------------------------
// Small helpers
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

function itemRow(id: string): PersonalItemRow | undefined {
	return waffleDb().prepare(`${ITEM_SELECT} WHERE p.id = ?`).get(id) as PersonalItemRow | undefined;
}

function requireItemRow(id: string): PersonalItemRow {
	const row = itemRow(id);
	if (row === undefined) throw new WaffleNotFoundError("personal item");
	return row;
}

function getItemOrThrow(id: string): PersonalItem {
	const item = getPersonalItem(id);
	if (item === null) throw new Error("personal item read did not persist");
	return item;
}

function eventRow(id: string): PersonalEventRow | undefined {
	return waffleDb().prepare(`SELECT ${EVENT_COLUMNS} FROM personal_events WHERE id = ?`).get(id) as
		| PersonalEventRow
		| undefined;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function validName(value: string): string {
	const name = typeof value === "string" ? value.trim() : "";
	if (name === "") throw new WaffleValidationError("name must not be empty");
	if (name.length > 200) throw new WaffleValidationError("name must be at most 200 characters");
	return name;
}

function validKind(value: string): PersonalKind {
	if (value !== "elapsed" && value !== "periodic") {
		throw new WaffleValidationError('kind must be "elapsed" or "periodic"');
	}
	return value;
}

function validInterval(kind: PersonalKind, value: number | null | undefined): number | null {
	if (kind === "elapsed") return null;
	if (value === null || value === undefined) {
		throw new WaffleValidationError("a periodic item needs intervalDays");
	}
	if (!Number.isInteger(value) || value < 1 || value > 3650) {
		throw new WaffleValidationError("intervalDays must be an integer between 1 and 3650");
	}
	return value;
}

function validHour(value: number): number {
	if (!Number.isInteger(value) || value < 0 || value > 23) {
		throw new WaffleValidationError("remindHour must be an integer between 0 and 23");
	}
	return value;
}

function validNote(value: string): string {
	if (typeof value !== "string") throw new WaffleValidationError("note must be a string");
	if (value.length > 2000) throw new WaffleValidationError("note must be at most 2000 characters");
	return value;
}

function validInstant(value: string, field: string): string {
	try {
		return parseInstant(value, WAFFLE_TIME_ZONE).toISOString();
	} catch {
		throw new WaffleValidationError(`${field} must be an ISO-8601 instant`);
	}
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface ListPersonalItemsOptions {
	includeArchived?: boolean;
}

/** Active items first, then archived, each by lowercase name. */
export function listPersonalItems(options: ListPersonalItemsOptions = {}): PersonalItem[] {
	const where = options.includeArchived === true ? "" : " WHERE p.archived_at IS NULL";
	const rows = waffleDb()
		.prepare(`${ITEM_SELECT}${where} ORDER BY p.archived_at IS NOT NULL, lower(p.name)`)
		.all() as unknown as PersonalItemRow[];
	return rows.map(toItem);
}

/** One item, archived or not. */
export function getPersonalItem(id: string): PersonalItem | null {
	const row = itemRow(id);
	return row === undefined ? null : toItem(row);
}

/** Check-ins of one item, newest first (default 50, capped at 200). */
export function listPersonalEvents(itemId: string, limit = 50): PersonalEvent[] {
	const capped = Math.max(1, Math.min(Math.trunc(limit), 200));
	const rows = waffleDb()
		.prepare(
			`SELECT ${EVENT_COLUMNS} FROM personal_events WHERE item_id = ? ORDER BY done_at DESC, created_at DESC, id DESC LIMIT ?`,
		)
		.all(itemId, capped) as unknown as PersonalEventRow[];
	return rows.map(toEvent);
}

// ---------------------------------------------------------------------------
// The denormalised reminder cache
// ---------------------------------------------------------------------------

/**
 * Recompute one item's `next_remind_at` from its current row (design:
 * denormalised cache). Null unless the item is periodic, reminders are on,
 * it is not archived, and it has a usable check-in. A due day equal to
 * `last_reminded_for` is already announced → null. Exported so the scheduler
 * (later phase) can refresh after firing.
 */
export function recomputePersonalReminder(id: string, now: Date = new Date()): void {
	const row = itemRow(id);
	if (row === undefined) return;
	const item = toItem(row);
	const dueDay = personalDueDay(item, WAFFLE_TIME_ZONE);
	let next: string | null = null;
	if (
		item.kind === "periodic" &&
		item.remind &&
		item.archivedAt === null &&
		item.lastDoneAt !== null &&
		dueDay !== null &&
		dueDay !== row.last_reminded_for
	) {
		next = personalRemindAt(item, WAFFLE_TIME_ZONE)?.toISOString() ?? null;
	}
	waffleDb()
		.prepare("UPDATE personal_items SET next_remind_at = ?, updated_at = ? WHERE id = ?")
		.run(next, now.toISOString(), id);
}

/** Ack pending personal notifications for an item (they are now stale). */
function ackPersonalNotifications(itemId: string, now: Date): void {
	waffleDb()
		.prepare(
			"UPDATE notifications SET acked_at = ?, action = 'dismiss' WHERE personal_item_id = ? AND acked_at IS NULL",
		)
		.run(now.toISOString(), itemId);
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export interface CreatePersonalItemInput {
	name: string;
	kind: PersonalKind;
	intervalDays?: number | null;
	remind?: boolean;
	remindHour?: number;
	note?: string;
	now?: Date;
	deviceId?: string;
	idempotencyKey?: string;
}

/** Create one personal item. A new item has no history, so nothing is armed. */
export function createPersonalItem(input: CreatePersonalItemInput): PersonalItem {
	const now = input.now ?? new Date();
	const at = now.toISOString();
	const name = validName(input.name);
	const kind = validKind(input.kind);
	const intervalDays = validInterval(kind, input.intervalDays);
	const remind = input.remind ?? kind === "periodic";
	const remindHour = validHour(input.remindHour ?? 9);
	const note = validNote(input.note ?? "");

	let changed = false;
	const item = runWrite(
		input.idempotencyKey,
		input.deviceId ?? null,
		requestFingerprint({ name, kind, intervalDays, remind, remindHour, note }),
		() => {
			const id = newId(now.getTime());
			waffleDb()
				.prepare(
					"INSERT INTO personal_items (id, name, note, kind, interval_days, remind, remind_hour, last_done_at, next_remind_at, last_reminded_for, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?)",
				)
				.run(id, name, note, kind, intervalDays, remind ? 1 : 0, remindHour, at, at);
			writeActivity({
				now,
				kind: "personal.created",
				entityType: "personal_item",
				entityId: id,
				payload: { name, kind },
				deviceId: input.deviceId ?? null,
			});
			// Uniform: the recompute holds the one rule, even when it can only
			// conclude "nothing to arm" on a fresh item.
			recomputePersonalReminder(id, now);
			changed = true;
			return getItemOrThrow(id);
		},
	);
	if (changed) emit("waffle-changed", {});
	return item;
}

// ---------------------------------------------------------------------------
// Update / archive
// ---------------------------------------------------------------------------

export type PersonalItemPatch = {
	name?: string;
	note?: string;
	kind?: PersonalKind;
	intervalDays?: number | null;
	remind?: boolean;
	remindHour?: number;
	archived?: boolean;
};

export interface PersonalWriteOptions {
	now?: Date;
	deviceId?: string;
	idempotencyKey?: string;
}

/**
 * Patch one item. Only a change that can move the due day re-arms the
 * reminder; a rename or note edit leaves `next_remind_at` untouched.
 * Archiving clears the cache and acks any unacked personal notification so
 * a stale phone alarm disappears.
 */
export function updatePersonalItem(
	id: string,
	patch: PersonalItemPatch,
	opts: PersonalWriteOptions = {},
): PersonalItem {
	const now = opts.now ?? new Date();
	const at = now.toISOString();
	const db = waffleDb();
	const archiving = patch.archived === true;
	let changed = false;

	const updated = runWrite(
		opts.idempotencyKey,
		opts.deviceId ?? null,
		requestFingerprint({ id, patch }),
		() => {
			const existing = requireItemRow(id);
			if (Object.keys(patch).length === 0) return toItem(existing);

			const name = patch.name === undefined ? existing.name : validName(patch.name);
			const note = patch.note === undefined ? existing.note : validNote(patch.note);
			const kind = patch.kind === undefined ? (existing.kind as PersonalKind) : validKind(patch.kind);
			const intervalDays = validInterval(
				kind,
				patch.intervalDays === undefined ? existing.interval_days : patch.intervalDays,
			);
			const remind = patch.remind === undefined ? existing.remind !== 0 : patch.remind;
			const remindHour =
				patch.remindHour === undefined ? existing.remind_hour : validHour(patch.remindHour);
			const archivedAt =
				patch.archived === undefined
					? existing.archived_at
					: patch.archived
						? at
						: null;

			const reminderChanged =
				kind !== existing.kind ||
				intervalDays !== existing.interval_days ||
				remind !== (existing.remind !== 0) ||
				remindHour !== existing.remind_hour ||
				archivedAt !== existing.archived_at;

			db.prepare(
				"UPDATE personal_items SET name = ?, note = ?, kind = ?, interval_days = ?, remind = ?, remind_hour = ?, archived_at = ?, updated_at = ? WHERE id = ?",
			).run(name, note, kind, intervalDays, remind ? 1 : 0, remindHour, archivedAt, at, id);

			if (archiving) {
				db.prepare("UPDATE personal_items SET next_remind_at = NULL WHERE id = ?").run(id);
				ackPersonalNotifications(id, now);
			}
			if (reminderChanged) recomputePersonalReminder(id, now);
			else db.prepare("UPDATE personal_items SET updated_at = ? WHERE id = ?").run(at, id);

			writeActivity({
				now,
				kind: "personal.updated",
				entityType: "personal_item",
				entityId: id,
				payload: { fields: Object.keys(patch) },
				deviceId: opts.deviceId ?? null,
			});
			changed = true;
			return getItemOrThrow(id);
		},
	);
	if (changed) emit("waffle-changed", {});
	return updated;
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

/** Hard-delete one item and its events; stale notifications are acked first. */
export function deletePersonalItem(id: string, opts: { now?: Date } = {}): void {
	const now = opts.now ?? new Date();
	let changed = false;
	const db = waffleDb();
	withTx(db, () => {
		requireItemRow(id);
		ackPersonalNotifications(id, now);
		db.prepare("DELETE FROM personal_events WHERE item_id = ?").run(id);
		db.prepare("DELETE FROM personal_items WHERE id = ?").run(id);
		writeActivity({
			now,
			kind: "personal.deleted",
			entityType: "personal_item",
			entityId: id,
			payload: {},
		});
		changed = true;
	});
	if (changed) emit("waffle-changed", {});
}

// ---------------------------------------------------------------------------
// Check-in / undo
// ---------------------------------------------------------------------------

export interface MarkPersonalDoneInput {
	at?: string | null;
	note?: string | null;
	now?: Date;
	deviceId?: string;
	idempotencyKey?: string;
}

/**
 * Append one check-in. `last_done_at` becomes the MAX of the events (so a
 * backdated check-in never moves it backwards), and the reminder cache is
 * recomputed from that new due day.
 */
export function markPersonalDone(
	id: string,
	input: MarkPersonalDoneInput = {},
): { item: PersonalItem; event: PersonalEvent } {
	const now = input.now ?? new Date();
	const at = input.at === undefined || input.at === null ? now.toISOString() : validInstant(input.at, "at");
	const note =
		input.note === undefined || input.note === null ? null : validNote(input.note);
	const db = waffleDb();
	let changed = false;

	const result = runWrite(
		input.idempotencyKey,
		input.deviceId ?? null,
		// Fingerprint the REQUEST, not the derived instant: a retry that omits
		// `at` must hash the same value even though `now` has moved on, or the
		// same Idempotency-Key would 409 instead of returning the first result.
		requestFingerprint({ itemId: id, at: input.at ?? null, note }),
		() => {
			requireItemRow(id);
			const eventId = newId(now.getTime());
			db.prepare(
				`INSERT INTO personal_events (${EVENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?)`,
			).run(eventId, id, at, note, input.deviceId ?? null, now.toISOString());
			db.prepare(
				"UPDATE personal_items SET last_done_at = (SELECT MAX(done_at) FROM personal_events WHERE item_id = ?), updated_at = ? WHERE id = ?",
			).run(id, now.toISOString(), id);
			recomputePersonalReminder(id, now);
			// A check-in supersedes a pending alert: the phone must not ring
			// for a cycle the owner just completed.
			ackPersonalNotifications(id, now);
			writeActivity({
				now,
				kind: "personal.done",
				entityType: "personal_item",
				entityId: id,
				payload: { eventId, doneAt: at },
				deviceId: input.deviceId ?? null,
			});
			changed = true;
			const row = eventRow(eventId);
			if (row === undefined) throw new Error("personal event insert did not persist");
			return { item: getItemOrThrow(id), event: toEvent(row) };
		},
	);
	if (changed) emit("waffle-changed", {});
	return result;
}

/**
 * Undo ONE check-in: delete the event, restore `last_done_at` to the MAX of
 * the remaining events (NULL when none), and re-arm the reminder.
 */
export function deletePersonalEvent(eventId: string, opts: { now?: Date } = {}): PersonalItem {
	const now = opts.now ?? new Date();
	const db = waffleDb();
	let changed = false;

	const item = withTx(db, () => {
		const event = eventRow(eventId);
		if (event === undefined) throw new WaffleNotFoundError("personal event");
		requireItemRow(event.item_id);
		db.prepare("DELETE FROM personal_events WHERE id = ?").run(eventId);
		db.prepare(
			"UPDATE personal_items SET last_done_at = (SELECT MAX(done_at) FROM personal_events WHERE item_id = ?), updated_at = ? WHERE id = ?",
		).run(event.item_id, now.toISOString(), event.item_id);
		recomputePersonalReminder(event.item_id, now);
		writeActivity({
			now,
			kind: "personal.undo",
			entityType: "personal_item",
			entityId: event.item_id,
			payload: { eventId },
		});
		changed = true;
		return getItemOrThrow(event.item_id);
	});
	if (changed) emit("waffle-changed", {});
	return item;
}

// ---------------------------------------------------------------------------
// Scheduler query
// ---------------------------------------------------------------------------

/** Active periodic items whose reminder is due at or before `now`, soonest
 *  first. The scheduler (later phase) turns these ids into notifications. */
export function personalDueIds(now: Date = new Date()): string[] {
	const rows = waffleDb()
		.prepare(
			"SELECT id FROM personal_items WHERE archived_at IS NULL AND kind = 'periodic' AND remind = 1 AND next_remind_at IS NOT NULL AND next_remind_at <= ? ORDER BY next_remind_at, id",
		)
		.all(now.toISOString()) as unknown as { id: string }[];
	return rows.map((row) => row.id);
}
