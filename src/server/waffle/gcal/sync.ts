/**
 * GOOGLE CALENDAR PUSH + PULL (segment 12.3–12.4, design §9.3–§9.4).
 *
 * PUSH: any Waffle write emits `waffle-changed` on the in-process bus. This
 * module listens, coalesces the burst into ONE reconcile after the design's
 * 2 s debounce, diffs the mirrored tasks against `gcal_events`, and
 * creates/patches/deletes events. The debounced queue itself is keyed per
 * task (`enqueueGcalWrite(taskId)` is the explicit entry point a caller can
 * use); a reconcile is the safety net that also catches a write that
 * arrived while Google was unreachable (brief 12.4).
 *
 * PULL: every 5 minutes (started from src/instrumentation.ts) and on demand
 * (`syncGcalNow` / POST /api/waffle/calendar/sync): `events.list` with the
 * stored `syncToken`, `showDeleted=true`, `singleEvents=false`,
 * `maxResults=2500`, following `nextPageToken`. A 410 clears the token and
 * does one full-window resync (one year back, two forward). The same
 * `singleEvents` value is sent on every call or Google would 410 forever.
 *
 * CONFLICTS (design §9.3): an event's `updated` is compared with the task's
 * `updated_at` and with the task's last-pushed `updated_at` stored beside
 * the mirror row. Only one side moved → take it. Both moved → the newer
 * instant wins and an `activity` row of kind `conflict` records both sides.
 *
 * REVIVAL GUARD (brief 12.4): a pull never resurrects a due date for a
 * completed, archived, or due-cleared task. The local deletion/completion
 * intent wins and the next push deletes the event.
 *
 * Every clock is the argument; the only timers are the coalescer and the
 * poll interval, both `unref()`ed and globalThis-backed (Next forks module
 * state per route entry, exactly like the db and the event bus).
 */

import { subscribe } from "../../../core/events.ts";
import { newId } from "../../../core/waffle/ids.ts";
import { GcalHttpError } from "./client.ts";
import type { GcalEvent, GcalEventList } from "./client.ts";
import { gcalAuthed, gcalState, readGcalStateRow, updateGcalState } from "./auth.ts";
import { resolveWaffle } from "../../../core/settings.ts";
import { readSettings } from "../../../store/settings.ts";
import { writeActivity } from "../activity.ts";
import { waffleDb } from "../db.ts";
import { getProject } from "../projects.ts";
import { getTask, updateTask, type TaskDetail } from "../tasks.ts";
import {
	eventFingerprint,
	eventToTaskDue,
	taskToEvent,
	waffleKind,
	waffleTaskId,
	type GcalEventInput,
	type TaskDue,
} from "./mapping.ts";

/** Design §9.3: a coalesced write settles 2 s after the last one. */
export const DEFAULT_PUSH_DEBOUNCE_MS = 2000;
/** Design §9.3: poll every five minutes. */
export const DEFAULT_POLL_INTERVAL_MS = 5 * 60_000;
/** Google's own page cap for events.list. */
export const EVENTS_MAX_RESULTS = 2500;
const DAY_MS = 86_400_000;
/** Full sync window: one year back, two forward (brief pitfall). */
export const FULL_SYNC_PAST_MS = 365 * DAY_MS;
export const FULL_SYNC_FUTURE_MS = 730 * DAY_MS;

interface GcalTimings {
	pushDebounceMs: number;
	pollIntervalMs: number;
}

const DEFAULT_TIMINGS: GcalTimings = {
	pushDebounceMs: DEFAULT_PUSH_DEBOUNCE_MS,
	pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
};

interface GcalSyncState {
	/** taskId → pending debounce timer. */
	pending: Map<string, ReturnType<typeof setTimeout>>;
	reconcileTimer: ReturnType<typeof setTimeout> | null;
	pollTimer: ReturnType<typeof setInterval> | null;
	initialTimer: ReturnType<typeof setTimeout> | null;
	unsubscribe: (() => void) | null;
	/** While a pull applies rows, the bus listener must not echo it back. */
	applyingRemote: boolean;
	started: boolean;
	timings: GcalTimings;
	/** Tail of the single-flight chain (see `serialized`). Never rejects. */
	chain: Promise<void>;
}

const globals = globalThis as { __lhGcalSync?: GcalSyncState };

function state(): GcalSyncState {
	return (globals.__lhGcalSync ??= {
		pending: new Map(),
		reconcileTimer: null,
		pollTimer: null,
		initialTimer: null,
		unsubscribe: null,
		applyingRemote: false,
		started: false,
		timings: { ...DEFAULT_TIMINGS },
		chain: Promise.resolve(),
	});
}

/**
 * The module's one single-flight primitive: append `run` to the shared
 * promise chain and return its result. A caller arriving while a unit is in
 * flight waits for that unit to settle instead of running beside it. The
 * chain tail is kept resolved, so a rejected unit is delivered to its own
 * caller without poisoning the next one.
 */
function serialized<T>(run: () => Promise<T>): Promise<T> {
	const sync = state();
	const result = sync.chain.then(run, run);
	sync.chain = result.then(
		() => undefined,
		() => undefined,
	);
	return result;
}

/** Tests only: shrink (or restore) the two timers. */
export function setGcalTimingsForTest(next: Partial<GcalTimings> | null): void {
	state().timings = next === null ? { ...DEFAULT_TIMINGS } : { ...DEFAULT_TIMINGS, ...next };
}

// ---------------------------------------------------------------------------
// The mirror ledger (`gcal_events`)
// ---------------------------------------------------------------------------

const MIRROR_COLUMNS = "event_id, calendar_id, task_id, etag, updated, status, summary, start_at, end_at, all_day, raw";

interface MirrorRow {
	event_id: string;
	calendar_id: string;
	task_id: string | null;
	etag: string | null;
	updated: string | null;
	status: string | null;
	summary: string | null;
	start_at: string | null;
	end_at: string | null;
	all_day: number;
	raw: string | null;
}

/** The bookkeeping stored in `gcal_events.raw` beside Google's event. */
interface MirrorMeta {
	event: GcalEvent | null;
	/** The task's `updated_at` at the moment this event was last written. */
	taskUpdatedAt: string | null;
	/** Fingerprint of the mapped event body last sent/applied. */
	fingerprint: string | null;
	/** Occurrences whose instance delete already wrote an EXDATE. */
	exdates: string[];
}

function emptyMeta(): MirrorMeta {
	return { event: null, taskUpdatedAt: null, fingerprint: null, exdates: [] };
}

function metaOf(row: MirrorRow): MirrorMeta {
	if (row.raw === null || row.raw === "") return emptyMeta();
	try {
		const parsed = JSON.parse(row.raw) as unknown;
		if (parsed === null || typeof parsed !== "object") return emptyMeta();
		const record = parsed as Record<string, unknown>;
		if (!("event" in record)) {
			// Tolerate a plain Google event body written by an earlier build.
			return { event: parsed as GcalEvent, taskUpdatedAt: null, fingerprint: null, exdates: [] };
		}
		const exdates = Array.isArray(record.exdates)
			? record.exdates.filter((value): value is string => typeof value === "string")
			: [];
		return {
			event: (record.event as GcalEvent | null) ?? null,
			taskUpdatedAt: typeof record.taskUpdatedAt === "string" ? record.taskUpdatedAt : null,
			fingerprint: typeof record.fingerprint === "string" ? record.fingerprint : null,
			exdates,
		};
	} catch {
		return emptyMeta();
	}
}

function readMirrorRow(eventId: string): MirrorRow | null {
	const row = waffleDb()
		.prepare(`SELECT ${MIRROR_COLUMNS} FROM gcal_events WHERE event_id = ?`)
		.get(eventId) as unknown as MirrorRow | undefined;
	return row ?? null;
}

function readMirrorRowForTask(taskId: string): MirrorRow | null {
	const row = waffleDb()
		.prepare(`SELECT ${MIRROR_COLUMNS} FROM gcal_events WHERE task_id = ? ORDER BY updated DESC LIMIT 1`)
		.get(taskId) as unknown as MirrorRow | undefined;
	return row ?? null;
}

function listMirrorRows(calendarId?: string): MirrorRow[] {
	const rows = (
		calendarId === undefined
			? waffleDb().prepare(`SELECT ${MIRROR_COLUMNS} FROM gcal_events`).all()
			: waffleDb().prepare(`SELECT ${MIRROR_COLUMNS} FROM gcal_events WHERE calendar_id = ?`).all(calendarId)
	) as unknown as MirrorRow[];
	return rows;
}

function writeMirrorRow(input: {
	calendarId: string;
	taskId: string | null;
	event: GcalEvent;
	meta: MirrorMeta;
}): void {
	const { event } = input;
	waffleDb()
		.prepare(
			`INSERT INTO gcal_events (event_id, calendar_id, task_id, etag, updated, status, summary, start_at, end_at, all_day, raw)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(event_id) DO UPDATE SET
			   calendar_id = excluded.calendar_id,
			   task_id = excluded.task_id,
			   etag = excluded.etag,
			   updated = excluded.updated,
			   status = excluded.status,
			   summary = excluded.summary,
			   start_at = excluded.start_at,
			   end_at = excluded.end_at,
			   all_day = excluded.all_day,
			   raw = excluded.raw`,
		)
		.run(
			event.id,
			input.calendarId,
			input.taskId,
			event.etag ?? null,
			event.updated ?? null,
			event.status ?? "confirmed",
			event.summary ?? null,
			event.start?.dateTime ?? event.start?.date ?? null,
			event.end?.dateTime ?? event.end?.date ?? null,
			event.start?.date === undefined ? 0 : 1,
			JSON.stringify(input.meta),
		);
}

function writeMirrorMeta(row: MirrorRow, meta: MirrorMeta): void {
	waffleDb().prepare("UPDATE gcal_events SET raw = ? WHERE event_id = ?").run(JSON.stringify(meta), row.event_id);
}

function deleteMirrorRow(eventId: string): void {
	waffleDb().prepare("DELETE FROM gcal_events WHERE event_id = ?").run(eventId);
}

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------

function writeConflict(input: {
	now: Date;
	task: TaskDetail;
	event: GcalEvent;
	winner: "local" | "remote";
}): void {
	writeActivity({
		now: input.now,
		kind: "conflict",
		entityType: "task",
		entityId: input.task.id,
		payload: {
			eventId: input.event.id,
			localUpdated: input.task.updatedAt,
			remoteUpdated: input.event.updated ?? null,
			winner: input.winner,
		},
	});
}

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

interface Counts {
	applied: number;
	conflicts: number;
}

function hasCalendar(): boolean {
	return readGcalStateRow().calendarId !== null;
}

/**
 * Queue one task for push after the debounce. A second call inside the
 * window replaces the timer — the queue is per task and coalescing (design
 * §9.3). Disconnected/no calendar is a no-op: the reconnect reconcile will
 * find the task.
 */
export function enqueueGcalWrite(taskId: string): void {
	const sync = state();
	if (!hasCalendar()) return;
	const existing = sync.pending.get(taskId);
	if (existing !== undefined) clearTimeout(existing);
	const timer = setTimeout(() => {
		sync.pending.delete(taskId);
		void flushGcalQueue().catch(() => undefined);
	}, sync.timings.pushDebounceMs);
	timer.unref?.();
	sync.pending.set(taskId, timer);
}

// ---------------------------------------------------------------------------
// Push
// ---------------------------------------------------------------------------

function encoded(value: string): string {
	return encodeURIComponent(value);
}

function requireOk<T>(reply: { status: number; data: T | null }, what: string): T {
	if (reply.status < 200 || reply.status >= 300) throw new GcalHttpError(reply.status, `${what} failed`);
	return reply.data as T;
}

/** The event body for a task, honouring the "mirror reminders" toggle. */
function localEventFor(task: TaskDetail): GcalEventInput {
	const project = task.projectId === null ? null : getProject(task.projectId);
	const mirrorReminders = resolveWaffle(readSettings()).mirrorRemindersToGcal;
	return taskToEvent({
		task,
		project,
		reminders: mirrorReminders ? task.reminders : [],
	});
}

function metaForPushed(event: GcalEvent, task: TaskDetail, fingerprint: string | null, exdates: string[]): MirrorMeta {
	return { event, taskUpdatedAt: task.updatedAt, fingerprint, exdates };
}

async function deleteMirroredEvent(row: MirrorRow): Promise<void> {
	const reply = await gcalAuthed(
		"DELETE",
		`/calendars/${encoded(row.calendar_id)}/events/${encoded(row.event_id)}`,
	);
	// 404/410: already gone (or the calendar itself is gone) — the ledger
	// row is the only thing left to clear.
	if (!(reply.status === 404 || reply.status === 410) && (reply.status < 200 || reply.status >= 300)) {
		throw new GcalHttpError(reply.status, "events.delete failed");
	}
	deleteMirrorRow(row.event_id);
}

/**
 * Delete the instances of a recurring series that the task already
 * completed (brief 12.4). `events.instances?originalStart=` finds the
 * occurrence; deleting it writes the EXDATE and leaves the series alone.
 * The deleted occurrences are recorded in the mirror meta so a later
 * reconcile never asks twice.
 */
async function deleteCompletedInstances(task: TaskDetail, mirror: MirrorRow): Promise<MirrorMeta> {
	const meta = metaOf(mirror);
	const handled = new Set(meta.exdates);
	const rows = waffleDb()
		.prepare(
			"SELECT occurrence_at FROM task_completions WHERE task_id = ? AND occurrence_at IS NOT NULL ORDER BY completed_at, id",
		)
		.all(task.id) as unknown as { occurrence_at: string }[];
	for (const row of rows.slice(-20)) {
		const occurrence = row.occurrence_at;
		if (handled.has(occurrence) || occurrence === task.dueAt) continue;
		const instances = await gcalAuthed<GcalEventList>(
			"GET",
			`/calendars/${encoded(mirror.calendar_id)}/events/${encoded(mirror.event_id)}/instances`,
			{ query: { originalStart: occurrence } },
		);
		if (instances.status === 404 || instances.status === 410) {
			handled.add(occurrence);
			continue;
		}
		const listed = requireOk(instances, "events.instances");
		if ((listed.items ?? []).length > 0) {
			const deleted = await gcalAuthed(
				"DELETE",
				`/calendars/${encoded(mirror.calendar_id)}/events/${encoded(mirror.event_id)}`,
				{ query: { originalStart: occurrence } },
			);
			if (
				!(deleted.status === 404 || deleted.status === 410 || deleted.status === 204) &&
				(deleted.status < 200 || deleted.status >= 300)
			) {
				throw new GcalHttpError(deleted.status, "events.delete instance failed");
			}
		}
		handled.add(occurrence);
	}
	meta.exdates = [...handled];
	writeMirrorMeta(mirror, meta);
	return meta;
}

/** Create or patch one task's event, or delete it when it no longer mirrors. */
async function pushTask(taskId: string): Promise<void> {
	const task = getTask(taskId);
	const mirror = readMirrorRowForTask(taskId);
	const mirrorable =
		task !== null && task.dueAt !== null && task.completedAt === null && task.archivedAt === null;
	if (!mirrorable) {
		if (mirror !== null) await deleteMirroredEvent(mirror);
		return;
	}
	const calendarId = readGcalStateRow().calendarId;
	if (calendarId === null) return;

	let meta = mirror === null ? emptyMeta() : metaOf(mirror);
	if (mirror !== null && task.recurrenceRule !== null) {
		meta = await deleteCompletedInstances(task, mirror);
	}

	const desired = localEventFor(task);
	const fingerprint = eventFingerprint(desired);
	if (mirror !== null && meta.fingerprint === fingerprint && mirror.calendar_id === calendarId) {
		return;
	}

	if (mirror === null) {
		const created = requireOk(
			await gcalAuthed<GcalEvent>("POST", `/calendars/${encoded(calendarId)}/events`, { body: desired }),
			"events.insert",
		);
		writeMirrorRow({
			calendarId,
			taskId: task.id,
			event: created,
			meta: metaForPushed(created, task, fingerprint, []),
		});
		return;
	}

	const patched = await gcalAuthed<GcalEvent>(
		"PATCH",
		`/calendars/${encoded(mirror.calendar_id)}/events/${encoded(mirror.event_id)}`,
		{
			body: desired,
			headers: mirror.etag === null ? {} : { "If-Match": mirror.etag },
		},
	);
	if (patched.status === 404 || patched.status === 410) {
		// The event vanished in Google while we were offline; the local task
		// still wants a mirror, so recreate it.
		const recreated = requireOk(
			await gcalAuthed<GcalEvent>("POST", `/calendars/${encoded(calendarId)}/events`, { body: desired }),
			"events.insert",
		);
		deleteMirrorRow(mirror.event_id);
		writeMirrorRow({
			calendarId,
			taskId: task.id,
			event: recreated,
			meta: metaForPushed(recreated, task, fingerprint, []),
		});
		return;
	}
	const updated = requireOk(patched, "events.patch");
	writeMirrorRow({
		calendarId: mirror.calendar_id,
		taskId: task.id,
		event: updated,
		meta: metaForPushed(updated, task, fingerprint, meta.exdates),
	});
}

/** Tasks whose mirror is out of date, plus tasks whose event must go away. */
function collectDirtyTasks(): string[] {
	const rows = waffleDb()
		.prepare("SELECT id, due_at, completed_at, archived_at, updated_at FROM tasks")
		.all() as unknown as {
		id: string;
		due_at: string | null;
		completed_at: string | null;
		archived_at: string | null;
		updated_at: string;
	}[];
	const dirty: string[] = [];
	for (const row of rows) {
		const mirror = readMirrorRowForTask(row.id);
		const mirrorable = row.due_at !== null && row.completed_at === null && row.archived_at === null;
		if (!mirrorable) {
			if (mirror !== null) dirty.push(row.id);
			continue;
		}
		if (mirror === null) {
			dirty.push(row.id);
			continue;
		}
		const meta = metaOf(mirror);
		if (meta.taskUpdatedAt === null || row.updated_at > meta.taskUpdatedAt) dirty.push(row.id);
	}
	return dirty;
}

/** Mirror rows whose task no longer exists at all (hard delete). */
function orphanMirrorRows(): MirrorRow[] {
	return waffleDb()
		.prepare(
			`SELECT ${MIRROR_COLUMNS} FROM gcal_events e
			 WHERE e.task_id IS NULL OR NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = e.task_id)`,
		)
		.all() as unknown as MirrorRow[];
}

/**
 * Push everything that is pending or dirty. Called by the route (forced
 * sync), by a local write's debounce, and by `syncGcalNow`. A failure
 * records `gcal_state.error` and rethrows so a route can answer honestly.
 *
 * Serialized: a second caller waits for the run already in flight instead
 * of racing it (two flushes both seeing "no mirror row" would insert two
 * Google events). `syncGcalNow` calls the unlocked form so it can hold the
 * chain across its own flush-then-poll unit.
 */
export function flushGcalQueue(): Promise<void> {
	return serialized(() => flushGcalQueueUnlocked());
}

async function flushGcalQueueUnlocked(): Promise<void> {
	const sync = state();
	const ids = new Set<string>();
	for (const [taskId, timer] of sync.pending) {
		clearTimeout(timer);
		ids.add(taskId);
	}
	sync.pending.clear();
	if (!hasCalendar()) return;
	try {
		for (const taskId of collectDirtyTasks()) ids.add(taskId);
		for (const taskId of ids) await pushTask(taskId);
		for (const row of orphanMirrorRows()) await deleteMirroredEvent(row);
	} catch (error) {
		recordSyncError(error);
		throw error;
	}
}

// ---------------------------------------------------------------------------
// Pull
// ---------------------------------------------------------------------------

class SyncTokenGoneError extends Error {
	constructor() {
		super("sync token is no longer valid");
		this.name = "SyncTokenGoneError";
	}
}

interface Listed {
	items: GcalEvent[];
	seen: Set<string>;
	nextSyncToken: string | null;
}

async function listEvents(input: {
	calendarId: string;
	full: boolean;
	syncToken: string | null;
	now: Date;
}): Promise<Listed> {
	const items: GcalEvent[] = [];
	const seen = new Set<string>();
	let pageToken: string | null = null;
	let nextSyncToken: string | null = null;
	const timeMin = new Date(input.now.getTime() - FULL_SYNC_PAST_MS).toISOString();
	const timeMax = new Date(input.now.getTime() + FULL_SYNC_FUTURE_MS).toISOString();
	for (let page = 0; page < 100; page += 1) {
		const query: Record<string, string | number | boolean> = {
			showDeleted: true,
			singleEvents: false,
			maxResults: EVENTS_MAX_RESULTS,
		};
		if (input.full) {
			query.timeMin = timeMin;
			query.timeMax = timeMax;
		} else {
			query.syncToken = input.syncToken ?? "";
		}
		if (pageToken !== null) query.pageToken = pageToken;
		const reply = await gcalAuthed<GcalEventList>(
			"GET",
			`/calendars/${encoded(input.calendarId)}/events`,
			{ query },
		);
		if (!input.full && reply.status === 410) throw new SyncTokenGoneError();
		const data = requireOk(reply, "events.list");
		for (const event of data.items ?? []) {
			if (typeof event.id !== "string") continue;
			items.push(event);
			seen.add(event.id);
		}
		pageToken = data.nextPageToken ?? null;
		if (pageToken === null) {
			nextSyncToken = data.nextSyncToken ?? null;
			break;
		}
	}
	return { items, seen, nextSyncToken };
}

function applyDue(task: TaskDetail, due: TaskDue, now: Date): void {
	if (
		task.dueAt === due.dueAt &&
		task.dueHasTime === due.dueHasTime &&
		task.dueTimezone === due.dueTimezone
	) {
		return;
	}
	updateTask(
		task.id,
		{ dueAt: due.dueAt, dueHasTime: due.dueHasTime, dueTimezone: due.dueTimezone },
		{ now },
	);
}

function clearTaskDue(task: TaskDetail, now: Date, event: GcalEvent, counts: Counts): void {
	if (task.dueAt === null) return;
	updateTask(task.id, { dueAt: null, dueHasTime: false, dueTimezone: null }, { now });
	writeActivity({
		now,
		kind: "gcal.event-deleted",
		entityType: "task",
		entityId: task.id,
		payload: { eventId: event.id, previousDueAt: task.dueAt },
	});
	counts.applied += 1;
}

/** Write/adopt the ledger row from a Google event for an existing task. */
function storeMirrorFromEvent(input: {
	calendarId: string;
	taskId: string;
	event: GcalEvent;
	exdates: string[];
}): void {
	const task = getTask(input.taskId);
	const fingerprint = task !== null && task.dueAt !== null ? eventFingerprint(localEventFor(task)) : null;
	writeMirrorRow({
		calendarId: input.calendarId,
		taskId: input.taskId,
		event: input.event,
		meta: {
			event: input.event,
			taskUpdatedAt: task?.updatedAt ?? null,
			fingerprint,
			exdates: input.exdates,
		},
	});
}

/** Apply one listed event (a tombstone included) to the local task. */
function applyRemoteEvent(input: {
	event: GcalEvent;
	calendarId: string;
	now: Date;
	counts: Counts;
}): void {
	const { event, calendarId, now, counts } = input;
	const taskId = waffleTaskId(event);
	if (taskId === null) return; // unmapped events in the Waffle calendar are ignored
	const kind = waffleKind(event);
	if (kind !== null && kind !== "task") return; // academic mirrors are not enrolled yet

	const mirror = readMirrorRow(event.id);
	const task = getTask(taskId);
	if (task === null) return; // the push reconcile removes the orphan row
	// The revival guard: never resurrect a completed/archived task's due.
	if (task.archivedAt !== null || task.completedAt !== null) return;

	if (event.status === "cancelled") {
		clearTaskDue(task, now, event, counts);
		if (mirror !== null) deleteMirrorRow(event.id);
		return;
	}

	const meta = mirror === null ? null : metaOf(mirror);
	const remoteUpdated = event.updated ?? "";
	const storedRemote = mirror?.updated ?? null;
	const remoteMoved = mirror === null || remoteUpdated > (storedRemote ?? "");
	const localMoved =
		mirror === null || meta === null || meta.taskUpdatedAt === null || task.updatedAt > meta.taskUpdatedAt;
	if (!remoteMoved && !localMoved) return;

	// A local due clear is a deletion intent; the stale event never wins.
	if (task.dueAt === null) {
		enqueueGcalWrite(taskId);
		return;
	}

	const due = eventToTaskDue(event);
	if (due === null) return;

	if (remoteMoved && localMoved) {
		if (remoteUpdated > task.updatedAt) {
			applyDue(task, due, now);
			storeMirrorFromEvent({
				calendarId,
				taskId,
				event,
				exdates: meta?.exdates ?? [],
			});
			writeConflict({ now, task, event, winner: "remote" });
			counts.applied += 1;
			counts.conflicts += 1;
		} else {
			enqueueGcalWrite(taskId);
			writeConflict({ now, task, event, winner: "local" });
			counts.conflicts += 1;
		}
		return;
	}
	if (remoteMoved) {
		applyDue(task, due, now);
		storeMirrorFromEvent({ calendarId, taskId, event, exdates: meta?.exdates ?? [] });
		counts.applied += 1;
		return;
	}
	// Only the local side moved: the next push carries it.
	enqueueGcalWrite(taskId);
}

/**
 * Full sync's safety net: every mirror row the window returned no longer
 * exists in Google → clear the due (and log it), then drop the row.
 */
function sweepMissingEvents(input: {
	seen: Set<string>;
	calendarId: string;
	now: Date;
	counts: Counts;
	timeMin: string;
	timeMax: string;
}): void {
	for (const row of listMirrorRows(input.calendarId)) {
		if (input.seen.has(row.event_id)) continue;
		if (row.start_at !== null && (row.start_at < input.timeMin || row.start_at > input.timeMax)) continue;
		const task = row.task_id === null ? null : getTask(row.task_id);
		if (task !== null && task.archivedAt === null && task.completedAt === null) {
			clearTaskDue(task, input.now, { id: row.event_id, status: "cancelled" }, input.counts);
		}
		deleteMirrorRow(row.event_id);
	}
}

async function pullOnce(now: Date): Promise<Counts> {
	const stateRow = readGcalStateRow();
	const calendarId = stateRow.calendarId;
	if (calendarId === null) return { applied: 0, conflicts: 0 };
	const startedFull = stateRow.syncToken === null;
	let full = startedFull;
	let listed: Listed;
	try {
		listed = await listEvents({ calendarId, full, syncToken: stateRow.syncToken, now });
	} catch (error) {
		if (!(error instanceof SyncTokenGoneError)) throw error;
		// 410 Gone: the token is dead — restart from a full window.
		full = true;
		listed = await listEvents({ calendarId, full: true, syncToken: null, now });
	}
	const counts: Counts = { applied: 0, conflicts: 0 };
	const sync = state();
	sync.applyingRemote = true;
	try {
		for (const event of listed.items) {
			applyRemoteEvent({ event, calendarId, now, counts });
		}
		if (full) {
			sweepMissingEvents({
				seen: listed.seen,
				calendarId,
				now,
				counts,
				timeMin: new Date(now.getTime() - FULL_SYNC_PAST_MS).toISOString(),
				timeMax: new Date(now.getTime() + FULL_SYNC_FUTURE_MS).toISOString(),
			});
		}
	} finally {
		sync.applyingRemote = false;
	}
	updateGcalState({
		syncToken: listed.nextSyncToken ?? stateRow.syncToken,
		...(full ? { lastFullSyncAt: now.toISOString() } : {}),
	});
	return counts;
}

/** A fixed, non-secret sync error line. */
function describeSyncError(error: unknown): string {
	if (error instanceof GcalHttpError) {
		return error.status === 0
			? "Google Calendar is unreachable"
			: `Google Calendar request failed (HTTP ${error.status})`;
	}
	return "Google Calendar sync failed";
}

function recordSyncError(error: unknown): void {
	try {
		if (!hasCalendar()) return;
		updateGcalState({ status: "error", error: describeSyncError(error) });
		console.error("[waffle gcal]", describeSyncError(error));
	} catch {
		// Recording the error must never replace it with one of its own.
	}
}

/**
 * One pull. Never throws to the caller: a failed poll records
 * `gcal_state.status = "error"` with one short line and returns zeroes
 * (design §9.4 — the app keeps working with Google disconnected).
 *
 * Serialized with the pushes: the 5-minute timer (and a route caller) must
 * not interleave with a sync in flight. `syncGcalNow` uses the unlocked
 * form so its own pull stays inside the one unit it holds.
 */
export function pollGcal(now: Date = new Date()): Promise<Counts> {
	return serialized(() => pollGcalUnlocked(now));
}

async function pollGcalUnlocked(now: Date): Promise<Counts> {
	if (gcalState().status === "disconnected" || !hasCalendar()) return { applied: 0, conflicts: 0 };
	try {
		const counts = await pullOnce(now);
		updateGcalState({ lastPollAt: now.toISOString(), status: "connected", error: null });
		return counts;
	} catch (error) {
		recordSyncError(error);
		return { applied: 0, conflicts: 0 };
	}
}

/**
 * Force both directions once: flush the local writes, then poll. This is
 * what POST /api/waffle/calendar/sync and the boot catch-up call.
 *
 * The whole flush-then-poll is one serialized unit, and it calls the
 * unlocked forms so it never deadlocks waiting on a chain it holds.
 */
export function syncGcalNow(now: Date = new Date()): Promise<void> {
	return serialized(async () => {
		if (!hasCalendar()) return;
		try {
			await flushGcalQueueUnlocked();
		} catch {
			return; // already recorded on gcal_state
		}
		await pollGcalUnlocked(now);
	});
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

function scheduleReconcile(): void {
	const sync = state();
	if (sync.reconcileTimer !== null) return;
	sync.reconcileTimer = setTimeout(() => {
		sync.reconcileTimer = null;
		// Design §9.3: a local write pushes AND pulls immediately (the pull
		// is suppressed from re-triggering this listener while it applies).
		void syncGcalNow().catch(() => undefined);
	}, sync.timings.pushDebounceMs);
	sync.reconcileTimer.unref?.();
}

/**
 * Start the mirror at boot (called from src/instrumentation.ts): subscribe
 * to `waffle-changed` for push, poll on the design's 5-minute interval, and
 * run one catch-up sync. Idempotent.
 */
export function startGcal(): void {
	const sync = state();
	if (sync.started) return;
	sync.started = true;
	sync.unsubscribe = subscribe((event) => {
		if (event.type !== "waffle-changed") return;
		if (sync.applyingRemote) return;
		scheduleReconcile();
	});
	sync.pollTimer = setInterval(() => {
		void pollGcal().catch(() => undefined);
	}, sync.timings.pollIntervalMs);
	sync.pollTimer.unref?.();
	sync.initialTimer = setTimeout(() => {
		sync.initialTimer = null;
		void syncGcalNow().catch(() => undefined);
	}, 0);
	sync.initialTimer.unref?.();
}

/** Stop timers/listening (tests and a clean shutdown). */
export function stopGcal(): void {
	const sync = state();
	sync.unsubscribe?.();
	sync.unsubscribe = null;
	if (sync.reconcileTimer !== null) clearTimeout(sync.reconcileTimer);
	sync.reconcileTimer = null;
	if (sync.pollTimer !== null) clearInterval(sync.pollTimer);
	sync.pollTimer = null;
	if (sync.initialTimer !== null) clearTimeout(sync.initialTimer);
	sync.initialTimer = null;
	for (const timer of sync.pending.values()) clearTimeout(timer);
	sync.pending.clear();
	sync.applyingRemote = false;
	sync.started = false;
}
