/**
 * TASKS — the spine of the engine (segment 09, tasks 09.2/09.3, design
 * §7.2 `tasks`, §8.2, §8.4).
 *
 * One module owns every SQL statement over `tasks`, `task_tags`,
 * `task_completions` and the task side of `reminders`; routes compose these
 * functions and never contain SQL. Recurrence is computed HERE (core
 * `nextOccurrence`), never in a route.
 *
 * ONE LEVEL OF SUBTASKS: `parent_id` may point only at a task that has no
 * parent of its own. A subtask inherits its parent's project and section.
 *
 * ORDER: `order_key` comes from core `orderKey`; a new task appends to the
 * end of its list (project + section, or parent for a subtask), and every
 * move rewrites it between the same two neighbours (`beforeId: null` means
 * "move to the end").
 *
 * DUE TIME TRAVELS WITH ITS ZONE: `due_has_time = 0` forces
 * `due_timezone = NULL`; a due time defaults the zone to the one design
 * §7.1 pins (`Asia/Kuala_Lumpur`). Instants are stored as ISO-8601 UTC —
 * a local `YYYY-MM-DD` input is converted through `parseInstant`, never
 * through `new Date("...")`.
 *
 * COMPLETION (09.3): a non-recurring task stamps `completed_at` and cancels
 * this occurrence's reminders; a fixed recurring task writes a
 * `task_completions` row for the OLD occurrence, advances `due_at` with
 * `nextOccurrence("fixed", after = now)`, keeps `completed_count`, and
 * re-arms the reminders for the new occurrence; `every!` (completion mode)
 * anchors the advance on the completion instant. Completing twice in the
 * same second is a no-op, so a client retry cannot advance twice.
 *
 * Every mutation writes one `activity` row and emits exactly one
 * `waffle-changed` (one fact for a bulk write of 500 ids). Writes accept an
 * optional `idempotencyKey`; a replay returns the first result and writes
 * nothing.
 */

import { emit } from "../../core/events.ts";
import { resolveWaffle } from "../../core/settings.ts";
import { newId, orderKey } from "../../core/waffle/ids.ts";
import {
	nextOccurrence,
	parseInstant,
	parseRule,
	zonedDate,
} from "../../core/waffle/recurrence.ts";
import { nextFire } from "../../core/waffle/reminder-time.ts";
import type { Reminder, ReminderKind, Task } from "../../core/waffle/types.ts";
import { readSettings } from "../../store/settings.ts";
import { writeActivity } from "./activity.ts";
import { waffleDb, withTx } from "./db.ts";
import { WAFFLE_TIME_ZONE, WaffleNotFoundError, WaffleValidationError } from "./entries.ts";
import { applyIdempotent, requestFingerprint } from "./idempotency.ts";
import { indexRow, removeRow } from "./search-index.ts";

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

interface TaskRow {
	id: string;
	project_id: string | null;
	section_id: string | null;
	parent_id: string | null;
	entry_id: string | null;
	title: string;
	notes: string;
	due_at: string | null;
	due_has_time: number;
	due_timezone: string | null;
	deadline_at: string | null;
	duration_min: number | null;
	priority: number;
	recurrence_rule: string | null;
	recurrence_mode: string | null;
	recurrence_dtstart: string | null;
	completed_at: string | null;
	completed_count: number;
	uncompletable: number;
	order_key: string;
	created_at: string;
	updated_at: string;
	archived_at: string | null;
	meta: string;
}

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

const TASK_COLUMNS =
	"id, project_id, section_id, parent_id, entry_id, title, notes, due_at, due_has_time, due_timezone, deadline_at, duration_min, priority, recurrence_rule, recurrence_mode, recurrence_dtstart, completed_at, completed_count, uncompletable, order_key, created_at, updated_at, archived_at, meta";

const REMINDER_COLUMNS =
	"id, task_id, kind, trigger_at, offset_min, rrule, rrule_dtstart, place_label, latitude, longitude, radius_m, enabled, next_fire_at, next_fire_occurrence, snoozed_until, last_fired_at, fire_count, created_at, updated_at";

function jsonRecord(raw: string): Record<string, unknown> {
	try {
		const parsed = JSON.parse(raw) as unknown;
		return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

function toTask(row: TaskRow): Task {
	return {
		id: row.id,
		projectId: row.project_id,
		sectionId: row.section_id,
		parentId: row.parent_id,
		entryId: row.entry_id,
		title: row.title,
		notes: row.notes,
		dueAt: row.due_at,
		dueHasTime: row.due_has_time !== 0,
		dueTimezone: row.due_timezone,
		deadlineAt: row.deadline_at,
		durationMin: row.duration_min,
		priority: row.priority as Task["priority"],
		recurrenceRule: row.recurrence_rule,
		recurrenceMode: row.recurrence_mode as Task["recurrenceMode"],
		recurrenceDtstart: row.recurrence_dtstart,
		completedAt: row.completed_at,
		completedCount: row.completed_count,
		uncompletable: row.uncompletable !== 0,
		orderKey: row.order_key,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		archivedAt: row.archived_at,
		meta: jsonRecord(row.meta),
	};
}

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

/**
 * A task as the API and the UI read it: the record plus the two details the
 * brief calls non-optional — its label ids and its reminder rows. It is
 * assignable to `Task`, so the plan's pinned return type still holds.
 */
export interface TaskDetail extends Task {
	labelIds: string[];
	reminders: Reminder[];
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

function taskRow(id: string): TaskRow | undefined {
	return waffleDb().prepare(`SELECT ${TASK_COLUMNS} FROM tasks WHERE id = ?`).get(id) as
		| TaskRow
		| undefined;
}

function requireTaskRow(id: string): TaskRow {
	const row = taskRow(id);
	if (row === undefined) throw new WaffleNotFoundError("task");
	return row;
}

function labelIdsOf(taskId: string): string[] {
	const rows = waffleDb()
		.prepare("SELECT tag_id FROM task_tags WHERE task_id = ?")
		.all(taskId) as unknown as { tag_id: string }[];
	return rows.map((row) => row.tag_id);
}

function remindersOf(taskId: string): Reminder[] {
	const rows = waffleDb()
		.prepare(`SELECT ${REMINDER_COLUMNS} FROM reminders WHERE task_id = ? ORDER BY created_at, id`)
		.all(taskId) as unknown as ReminderRow[];
	return rows.map(toReminder);
}

/** The full read: task + label ids + reminder rows. */
export function getTask(id: string): TaskDetail | null {
	const row = taskRow(id);
	return row === undefined ? null : detailFromRow(row);
}

function detailFromRow(row: TaskRow): TaskDetail {
	return { ...toTask(row), labelIds: labelIdsOf(row.id), reminders: remindersOf(row.id) };
}

/** One read-only activity line for the task drawer (segment 26.4). */
export interface TaskActivityRow {
	/** ISO-8601 UTC. */
	at: string;
	kind: string;
}

/** The drawer's read budget — enough history to be useful, never a dump. */
export const TASK_ACTIVITY_LIMIT = 50;

/**
 * The task's `activity` rows, newest first, capped (segment 26.4).
 *
 * Read-only: no event and no write. An unknown id is the store's 404, so the
 * route maps it exactly like the other `[id]` reads.
 */
export function listTaskActivity(
	taskId: string,
	limit: number = TASK_ACTIVITY_LIMIT,
): TaskActivityRow[] {
	const exists = waffleDb().prepare("SELECT 1 FROM tasks WHERE id = ?").get(taskId);
	if (exists === undefined) throw new WaffleNotFoundError("task");
	const capped = Math.max(1, Math.min(Math.trunc(limit), 200));
	const rows = waffleDb()
		.prepare(
			"SELECT at, kind FROM activity WHERE entity_type = 'task' AND entity_id = ? ORDER BY at DESC, id DESC LIMIT ?",
		)
		.all(taskId, capped) as unknown as TaskActivityRow[];
	return rows.map((row) => ({ at: row.at, kind: row.kind }));
}

function labelNames(taskId: string): string[] {
	const rows = waffleDb()
		.prepare(
			"SELECT t.name AS name FROM tags t JOIN task_tags tt ON tt.tag_id = t.id WHERE tt.task_id = ? ORDER BY t.name",
		)
		.all(taskId) as unknown as { name: string }[];
	return rows.map((row) => row.name);
}

function projectName(projectId: string | null): string {
	if (projectId === null) return "";
	const row = waffleDb().prepare("SELECT name FROM projects WHERE id = ?").get(projectId) as
		| { name: string }
		| undefined;
	return row?.name ?? "";
}

function sectionName(sectionId: string | null): string {
	if (sectionId === null) return "";
	const row = waffleDb().prepare("SELECT name FROM sections WHERE id = ?").get(sectionId) as
		| { name: string }
		| undefined;
	return row?.name ?? "";
}

/** (Re)index a task: title + notes, with project/section/labels in `extra`. */
function indexTask(task: Task): void {
	indexRow({
		ownerType: "task",
		ownerId: task.id,
		title: task.title,
		body: task.notes,
		extra: [projectName(task.projectId), sectionName(task.sectionId), ...labelNames(task.id)]
			.filter((part) => part !== "")
			.join(" "),
	});
}

// ---------------------------------------------------------------------------
// Validation and the merged column record
// ---------------------------------------------------------------------------

function validInstant(value: string, field: string): string {
	try {
		return parseInstant(value, WAFFLE_TIME_ZONE).toISOString();
	} catch {
		throw new WaffleValidationError(`${field} must be an ISO-8601 instant`);
	}
}

function requireTitle(value: string): string {
	const title = value.trim();
	if (title === "") throw new WaffleValidationError("title must not be empty");
	return title;
}

function validPriority(value: number): 1 | 2 | 3 | 4 {
	if (!Number.isInteger(value) || value < 1 || value > 4) {
		throw new WaffleValidationError("priority must be 1, 2, 3 or 4");
	}
	return value as 1 | 2 | 3 | 4;
}

function validDuration(value: number | null): number | null {
	if (value === null) return null;
	if (!Number.isInteger(value) || value < 1) {
		throw new WaffleValidationError("durationMin must be a positive integer");
	}
	return value;
}

function validLabels(labelIds: string[]): string[] {
	const unique = [...new Set(labelIds)];
	const lookup = waffleDb().prepare("SELECT 1 FROM tags WHERE id = ?");
	for (const labelId of unique) {
		if (lookup.get(labelId) === undefined) throw new WaffleNotFoundError("label");
	}
	return unique;
}

function requireProject(projectId: string | null): void {
	if (projectId === null) return;
	const row = waffleDb().prepare("SELECT 1 FROM projects WHERE id = ? AND archived_at IS NULL").get(projectId);
	if (row === undefined) throw new WaffleNotFoundError("project");
}

function requireSection(sectionId: string | null): string | null {
	if (sectionId === null) return null;
	const row = waffleDb().prepare("SELECT project_id FROM sections WHERE id = ?").get(sectionId) as
		| { project_id: string }
		| undefined;
	if (row === undefined) throw new WaffleNotFoundError("section");
	return row.project_id;
}

interface TaskColumns {
	project_id: string | null;
	section_id: string | null;
	parent_id: string | null;
	entry_id: string | null;
	title: string;
	notes: string;
	due_at: string | null;
	due_has_time: number;
	due_timezone: string | null;
	deadline_at: string | null;
	duration_min: number | null;
	priority: number;
	recurrence_rule: string | null;
	recurrence_mode: string | null;
	recurrence_dtstart: string | null;
	completed_at: string | null;
	completed_count: number;
	uncompletable: number;
	order_key: string;
}

function columnsFromRow(row: TaskRow): TaskColumns {
	return {
		project_id: row.project_id,
		section_id: row.section_id,
		parent_id: row.parent_id,
		entry_id: row.entry_id,
		title: row.title,
		notes: row.notes,
		due_at: row.due_at,
		due_has_time: row.due_has_time,
		due_timezone: row.due_timezone,
		deadline_at: row.deadline_at,
		duration_min: row.duration_min,
		priority: row.priority,
		recurrence_rule: row.recurrence_rule,
		recurrence_mode: row.recurrence_mode,
		recurrence_dtstart: row.recurrence_dtstart,
		completed_at: row.completed_at,
		completed_count: row.completed_count,
		uncompletable: row.uncompletable,
		order_key: row.order_key,
	};
}

/** A patch as the routes/UI send it: writable fields only. */
export interface TaskPatch {
	title?: string;
	notes?: string;
	projectId?: string | null;
	sectionId?: string | null;
	dueAt?: string | null;
	dueHasTime?: boolean;
	dueTimezone?: string | null;
	deadlineAt?: string | null;
	durationMin?: number | null;
	priority?: 1 | 2 | 3 | 4;
	recurrenceRule?: string | null;
	recurrenceMode?: "fixed" | "completion" | null;
	recurrenceDtstart?: string | null;
	uncompletable?: boolean;
	labelIds?: string[];
}

/** Apply a validated patch to a column record. Throws on every bad value. */
function applyPatch(columns: TaskColumns, patch: TaskPatch, now: Date): TaskColumns {
	const next = { ...columns };

	if (patch.title !== undefined) next.title = requireTitle(patch.title);
	if (patch.notes !== undefined) next.notes = patch.notes;
	if (patch.durationMin !== undefined) next.duration_min = validDuration(patch.durationMin);
	if (patch.priority !== undefined) next.priority = validPriority(patch.priority);
	if (patch.uncompletable !== undefined) next.uncompletable = patch.uncompletable ? 1 : 0;

	// ── placement ──────────────────────────────────────────────────────────
	if (patch.projectId !== undefined) {
		requireProject(patch.projectId);
		next.project_id = patch.projectId;
	}
	if (patch.sectionId !== undefined) {
		const sectionProject = requireSection(patch.sectionId);
		if (sectionProject !== null) {
			if (next.project_id !== null && next.project_id !== sectionProject) {
				throw new WaffleValidationError("the section belongs to a different project");
			}
			next.project_id = sectionProject;
		}
		next.section_id = patch.sectionId;
	}
	// A section always belongs to the task's project; a task that changes
	// project drops a column from the old one.
	if (next.section_id !== null) {
		const sectionProject = requireSection(next.section_id);
		if (next.project_id === null) next.project_id = sectionProject;
		else if (sectionProject !== null && next.project_id !== sectionProject) next.section_id = null;
	}

	// ── due / deadline ─────────────────────────────────────────────────────
	if (patch.dueAt !== undefined) {
		next.due_at = patch.dueAt === null ? null : validInstant(patch.dueAt, "dueAt");
		if (next.due_at === null) {
			next.due_has_time = 0;
			next.due_timezone = null;
		}
	}
	if (patch.dueHasTime !== undefined) {
		if (patch.dueHasTime && next.due_at === null) {
			throw new WaffleValidationError("dueHasTime requires a dueAt");
		}
		next.due_has_time = patch.dueHasTime ? 1 : 0;
	}
	if (patch.dueTimezone !== undefined) {
		if (patch.dueTimezone !== null && next.due_has_time === 0) {
			throw new WaffleValidationError("dueTimezone requires dueHasTime");
		}
		next.due_timezone = patch.dueTimezone;
	}
	// They travel together: a time always has a zone, an all-day date never does.
	if (next.due_at === null) {
		next.due_has_time = 0;
		next.due_timezone = null;
	} else if (next.due_has_time !== 0) {
		next.due_timezone ??= WAFFLE_TIME_ZONE;
	} else {
		next.due_timezone = null;
	}
	if (patch.deadlineAt !== undefined) {
		next.deadline_at = patch.deadlineAt === null ? null : validInstant(patch.deadlineAt, "deadlineAt");
	}

	// ── recurrence ─────────────────────────────────────────────────────────
	if (patch.recurrenceRule !== undefined) {
		if (patch.recurrenceRule === null || patch.recurrenceRule.trim() === "") {
			next.recurrence_rule = null;
			next.recurrence_mode = null;
			next.recurrence_dtstart = null;
		} else {
			try {
				parseRule(patch.recurrenceRule);
			} catch {
				throw new WaffleValidationError("recurrenceRule is not a supported RRULE");
			}
			next.recurrence_rule = patch.recurrenceRule;
			next.recurrence_mode = next.recurrence_mode ?? "fixed";
		}
	}
	if (patch.recurrenceMode !== undefined) {
		if (patch.recurrenceMode === null) {
			next.recurrence_mode = next.recurrence_rule === null ? null : "fixed";
		} else {
			if (next.recurrence_rule === null) {
				throw new WaffleValidationError("recurrenceMode requires a recurrenceRule");
			}
			next.recurrence_mode = patch.recurrenceMode;
		}
	}
	if (patch.recurrenceDtstart !== undefined) {
		next.recurrence_dtstart = patch.recurrenceDtstart;
	}
	if (next.recurrence_rule !== null) {
		next.recurrence_dtstart ??= next.due_at ?? now.toISOString();
	} else {
		next.recurrence_mode = null;
		next.recurrence_dtstart = null;
	}

	return next;
}

// ---------------------------------------------------------------------------
// Ordering
// ---------------------------------------------------------------------------

interface TaskScope {
	projectId: string | null;
	sectionId: string | null;
	parentId: string | null;
}

function scopeSql(scope: TaskScope): { where: string; params: (string | null)[] } {
	if (scope.parentId !== null) {
		return { where: "parent_id = ?", params: [scope.parentId] };
	}
	return {
		where: "parent_id IS NULL AND project_id IS ? AND section_id IS ?",
		params: [scope.projectId, scope.sectionId],
	};
}

/** The next key at the end of a list (optionally ignoring the moving row). */
function appendKey(scope: TaskScope, ignoreId: string | null): string {
	const { where, params } = scopeSql(scope);
	const row = waffleDb()
		.prepare(
			`SELECT order_key FROM tasks WHERE ${where} AND id IS NOT ? AND archived_at IS NULL ORDER BY order_key DESC LIMIT 1`,
		)
		.get(...params, ignoreId) as { order_key: string } | undefined;
	return orderKey(row?.order_key ?? null, null);
}

/** The key between the row before `before` and `before`, in one scope. */
function betweenKey(scope: TaskScope, movingId: string, beforeKey: string, beforeId: string): string {
	const { where, params } = scopeSql(scope);
	const previous = waffleDb()
		.prepare(
			`SELECT order_key FROM tasks WHERE ${where} AND id NOT IN (?, ?) AND order_key < ? ORDER BY order_key DESC LIMIT 1`,
		)
		.get(...params, movingId, beforeId, beforeKey) as { order_key: string } | undefined;
	try {
		return orderKey(previous?.order_key ?? null, beforeKey);
	} catch {
		throw new WaffleValidationError("beforeId is not orderable in that list");
	}
}

// ---------------------------------------------------------------------------
// Automatic reminders (R1, design §8.2)
// ---------------------------------------------------------------------------

/**
 * R1: the FIRST time a task receives a due TIME, add one relative reminder at
 * `settings.waffle.defaultReminderOffsetMin` (factory 30; 0 disables them).
 *
 * "EXACTLY ONCE" has no column in the v1 schema, so the marker is an
 * `activity` row (`task.auto-reminder`, entity = the task): editing the task
 * later finds it and adds nothing, and deleting the automatic reminder does
 * not recreate it — the audit row survives the reminder row. The marker row
 * is also the second half of the audit trail, which is why this one task
 * mutation writes two activity rows (create + auto reminder).
 */
function ensureAutomaticReminder(task: TaskDetail, now: Date): void {
	if (task.dueAt === null || !task.dueHasTime) return;
	const db = waffleDb();
	const marker = db
		.prepare(
			"SELECT 1 FROM activity WHERE kind = 'task.auto-reminder' AND entity_type = 'task' AND entity_id = ?",
		)
		.get(task.id);
	if (marker !== undefined) return;
	const offsetMin = resolveWaffle(readSettings()).defaultReminderOffsetMin;
	if (offsetMin <= 0) return;
	const id = newId(now.getTime());
	const at = now.toISOString();
	db.prepare(
		"INSERT INTO reminders (id, task_id, kind, offset_min, enabled, fire_count, created_at, updated_at) VALUES (?, ?, 'relative', ?, 1, 0, ?, ?)",
	).run(id, task.id, offsetMin, at, at);
	writeActivity({
		now,
		kind: "task.auto-reminder",
		entityType: "task",
		entityId: task.id,
		payload: { reminderId: id, offsetMin },
	});
	refreshTaskReminders(task.id, now);
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export interface CreateTaskInput extends TaskPatch {
	title: string;
	parentId?: string | null;
	idempotencyKey?: string;
	deviceId?: string;
	now?: Date;
}

/**
 * Create one task. The plan's pinned `createTask(input): Task` is satisfied
 * by the richer `TaskDetail` (a `Task` plus label ids and reminders).
 */
export function createTask(input: CreateTaskInput): TaskDetail {
	const now = input.now ?? new Date();
	const at = now.toISOString();
	const parentId = input.parentId ?? null;

	let parent: TaskRow | null = null;
	if (parentId !== null) {
		const row = taskRow(parentId);
		if (row === undefined) throw new WaffleNotFoundError("parent task");
		if (row.parent_id !== null) {
			throw new WaffleValidationError("a task nests one level: the parent already has a parent");
		}
		if (input.projectId !== undefined && input.projectId !== row.project_id) {
			throw new WaffleValidationError("a subtask inherits its parent's project");
		}
		if (input.sectionId !== undefined && input.sectionId !== row.section_id) {
			throw new WaffleValidationError("a subtask inherits its parent's section");
		}
		parent = row;
	}

	const base: TaskColumns = {
		project_id: parent?.project_id ?? null,
		section_id: parent?.section_id ?? null,
		parent_id: parentId,
		entry_id: null,
		title: requireTitle(input.title),
		notes: "",
		due_at: null,
		due_has_time: 0,
		due_timezone: null,
		deadline_at: null,
		duration_min: null,
		priority: 4,
		recurrence_rule: null,
		recurrence_mode: null,
		recurrence_dtstart: null,
		completed_at: null,
		completed_count: 0,
		uncompletable: 0,
		order_key: "",
	};
	const columns = applyPatch(base, input, now);
	const labelIds = input.labelIds === undefined ? [] : validLabels(input.labelIds);

	const db = waffleDb();
	let changed = false;
	const task = runWrite(
		input.idempotencyKey,
		input.deviceId ?? null,
		requestFingerprint({
			title: columns.title,
			notes: columns.notes,
			projectId: columns.project_id,
			sectionId: columns.section_id,
			parentId: columns.parent_id,
			dueAt: columns.due_at,
			dueHasTime: columns.due_has_time,
			dueTimezone: columns.due_timezone,
			deadlineAt: columns.deadline_at,
			durationMin: columns.duration_min,
			priority: columns.priority,
			recurrenceRule: columns.recurrence_rule,
			recurrenceMode: columns.recurrence_mode,
			recurrenceDtstart: columns.recurrence_dtstart,
			uncompletable: columns.uncompletable,
			labelIds,
		}),
		() => {
			const id = newId(now.getTime());
			const scope: TaskScope = {
				projectId: columns.project_id,
				sectionId: columns.section_id,
				parentId: columns.parent_id,
			};
			const order_key = appendKey(scope, null);
			db.prepare(
				`INSERT INTO tasks (${TASK_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(
				id,
				columns.project_id,
				columns.section_id,
				columns.parent_id,
				columns.entry_id,
				columns.title,
				columns.notes,
				columns.due_at,
				columns.due_has_time,
				columns.due_timezone,
				columns.deadline_at,
				columns.duration_min,
				columns.priority,
				columns.recurrence_rule,
				columns.recurrence_mode,
				columns.recurrence_dtstart,
				columns.completed_at,
				columns.completed_count,
				columns.uncompletable,
				order_key,
				at,
				at,
				null,
				"{}",
			);
			const tag = db.prepare("INSERT INTO task_tags (task_id, tag_id) VALUES (?, ?)");
			for (const labelId of labelIds) tag.run(id, labelId);

			const row = taskRow(id);
			if (row === undefined) throw new Error("task insert did not persist");
			const detail = detailFromRow(row);
			indexTask(detail);
			writeActivity({
				now,
				kind: "task.created",
				entityType: "task",
				entityId: id,
				payload: {
					title: columns.title,
					projectId: columns.project_id,
					parentId: columns.parent_id,
				},
			});
			const created = getTaskOrThrow(id);
			ensureAutomaticReminder(created, now);
			changed = true;
			return getTaskOrThrow(id);
		},
	);
	if (changed) emit("waffle-changed", {});
	return task;
}

function getTaskOrThrow(id: string): TaskDetail {
	const task = getTask(id);
	if (task === null) throw new Error("task read did not persist");
	return task;
}

// ---------------------------------------------------------------------------
// Read / list
// ---------------------------------------------------------------------------

export interface ListTasksQuery {
	projectId?: string;
	sectionId?: string;
	/** `null` = only roots; a string = that parent's subtasks. */
	parentId?: string | null;
	labelId?: string;
	/** A local-day view over `due_at` (design §8.3). */
	view?: "today" | "upcoming" | "completed";
	completed?: boolean;
	includeArchived?: boolean;
	q?: string;
	cursor?: string;
	limit?: number;
	now?: Date;
}

export interface ListTasksResult {
	tasks: TaskDetail[];
	next: string | null;
}

function encodeCursor(orderKeyValue: string, id: string): string {
	return Buffer.from(`${orderKeyValue}\n${id}`, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): { orderKey: string; id: string } {
	let decoded: string;
	try {
		decoded = Buffer.from(cursor, "base64url").toString("utf8");
	} catch {
		throw new WaffleValidationError("cursor is not valid base64url");
	}
	const split = decoded.indexOf("\n");
	if (split <= 0 || split === decoded.length - 1) {
		throw new WaffleValidationError("cursor does not encode (order_key, id)");
	}
	return { orderKey: decoded.slice(0, split), id: decoded.slice(split + 1) };
}

/** The UTC instant of local midnight, `daysAhead` local days from `now`. */
function localDayStart(now: Date, daysAhead: number): string {
	const today = zonedDate(now, WAFFLE_TIME_ZONE);
	const utc = new Date(Date.UTC(today.year, today.month - 1, today.day) + daysAhead * 86_400_000);
	const localDate = utc.toISOString().slice(0, 10);
	return parseInstant(localDate, WAFFLE_TIME_ZONE).toISOString();
}

/** Tasks in manual order, newest list-first, cursor-paginated. */
export function listTasks(q: ListTasksQuery = {}): ListTasksResult {
	const limit = Math.max(1, Math.min(Math.trunc(q.limit ?? 100), 500));
	const now = q.now ?? new Date();
	const where: string[] = [];
	const params: (string | number | null)[] = [];

	if (q.includeArchived !== true) where.push("archived_at IS NULL");
	if (q.projectId !== undefined) {
		where.push("project_id = ?");
		params.push(q.projectId);
	}
	if (q.sectionId !== undefined) {
		where.push("section_id = ?");
		params.push(q.sectionId);
	}
	if (q.parentId !== undefined) {
		where.push(q.parentId === null ? "parent_id IS NULL" : "parent_id = ?");
		if (q.parentId !== null) params.push(q.parentId);
	}
	if (q.labelId !== undefined) {
		where.push("EXISTS (SELECT 1 FROM task_tags tt WHERE tt.task_id = tasks.id AND tt.tag_id = ?)");
		params.push(q.labelId);
	}
	if (q.completed !== undefined) {
		where.push(q.completed ? "completed_at IS NOT NULL" : "completed_at IS NULL");
	}
	if (q.q !== undefined && q.q.trim() !== "") {
		where.push("title LIKE ? COLLATE NOCASE");
		params.push(`%${q.q.trim()}%`);
	}

	if (q.view !== undefined) {
		if (q.view === "completed") {
			where.push("completed_at IS NOT NULL");
		} else {
			where.push("completed_at IS NULL AND due_at IS NOT NULL");
			const tomorrow = localDayStart(now, 1);
			if (q.view === "today") {
				where.push("due_at < ?");
				params.push(tomorrow);
			} else {
				where.push("due_at >= ?");
				params.push(tomorrow);
			}
		}
	}

	if (q.cursor !== undefined) {
		const cursor = decodeCursor(q.cursor);
		where.push("(order_key > ? OR (order_key = ? AND id > ?))");
		params.push(cursor.orderKey, cursor.orderKey, cursor.id);
	}

	const rows = waffleDb()
		.prepare(
			`SELECT ${TASK_COLUMNS} FROM tasks ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY order_key, id LIMIT ?`,
		)
		.all(...params, limit + 1) as unknown as TaskRow[];
	const page = rows.slice(0, limit);
	const last = page.at(-1);
	return {
		tasks: page.map(detailFromRow),
		next: rows.length > limit && last !== undefined ? encodeCursor(last.order_key, last.id) : null,
	};
}

/** Write the merged column record back (one prepared statement). */
function writeColumns(columns: TaskColumns, id: string, at: string): void {
	waffleDb()
		.prepare(
			`UPDATE tasks SET project_id = ?, section_id = ?, parent_id = ?, entry_id = ?, title = ?, notes = ?, due_at = ?, due_has_time = ?, due_timezone = ?, deadline_at = ?, duration_min = ?, priority = ?, recurrence_rule = ?, recurrence_mode = ?, recurrence_dtstart = ?, completed_at = ?, completed_count = ?, uncompletable = ?, order_key = ?, updated_at = ? WHERE id = ?`,
		)
		.run(
			columns.project_id,
			columns.section_id,
			columns.parent_id,
			columns.entry_id,
			columns.title,
			columns.notes,
			columns.due_at,
			columns.due_has_time,
			columns.due_timezone,
			columns.deadline_at,
			columns.duration_min,
			columns.priority,
			columns.recurrence_rule,
			columns.recurrence_mode,
			columns.recurrence_dtstart,
			columns.completed_at,
			columns.completed_count,
			columns.uncompletable,
			columns.order_key,
			at,
			id,
		);
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

export interface WriteOptions {
	idempotencyKey?: string;
	deviceId?: string;
	now?: Date;
}

/** Patch a task; `labelIds` replaces the label set. One event. */
export function updateTask(id: string, patch: TaskPatch, opts: WriteOptions = {}): TaskDetail {
	const now = opts.now ?? new Date();
	const at = now.toISOString();
	const labelIds = patch.labelIds === undefined ? undefined : validLabels(patch.labelIds);
	const fields = Object.keys(patch).filter((field) => field !== "labelIds");
	const db = waffleDb();
	let changed = false;

	const updated = runWrite(
		opts.idempotencyKey,
		opts.deviceId ?? null,
		requestFingerprint({ id, patch }),
		() => {
			const existing = requireTaskRow(id);
			if (fields.length === 0 && labelIds === undefined) return detailFromRow(existing);

			const previous = columnsFromRow(existing);
			const columns = applyPatch(previous, patch, now);
			// A placement change re-appends when it crosses a list boundary.
			const movedScope =
				columns.project_id !== previous.project_id || columns.section_id !== previous.section_id;
			if (movedScope && columns.parent_id === null) {
				columns.order_key = appendKey(
					{
						projectId: columns.project_id,
						sectionId: columns.section_id,
						parentId: null,
					},
					id,
				);
			}

			writeColumns(columns, id, at);

			if (labelIds !== undefined) {
				db.prepare("DELETE FROM task_tags WHERE task_id = ?").run(id);
				const insert = db.prepare("INSERT INTO task_tags (task_id, tag_id) VALUES (?, ?)");
				for (const labelId of labelIds) insert.run(id, labelId);
			}

			const row = taskRow(id);
			if (row === undefined) throw new Error("task update did not persist");
			const detail = detailFromRow(row);
			indexTask(detail);
			writeActivity({
				now,
				kind: "task.updated",
				entityType: "task",
				entityId: id,
				payload: { fields: Object.keys(patch) },
			});
			if (
				columns.project_id !== previous.project_id ||
				columns.section_id !== previous.section_id
			) {
				// Subtasks live with their parent.
				db.prepare(
					"UPDATE tasks SET project_id = ?, section_id = ?, updated_at = ? WHERE parent_id = ?",
				).run(columns.project_id, columns.section_id, at, id);
			}
			if (patch.dueAt !== undefined || patch.dueHasTime !== undefined) {
				// A due-time change can move every reminder; the cache is refreshed
				// here so the scheduler only ever reads a fresh column (design §8.2).
				refreshTaskReminders(id, now);
				ensureAutomaticReminder(getTaskOrThrow(id), now);
			}
			changed = true;
			return getTaskOrThrow(id);
		},
	);
	if (changed) emit("waffle-changed", {});
	return updated;
}

// ---------------------------------------------------------------------------
// Move
// ---------------------------------------------------------------------------

export interface MoveTaskTarget {
	projectId?: string | null;
	sectionId?: string | null;
	beforeId?: string | null;
}

/** Move a task to another list (or to the end of the same one). */
export function moveTask(id: string, to: MoveTaskTarget, opts: WriteOptions = {}): TaskDetail {
	const now = opts.now ?? new Date();
	const db = waffleDb();
	let changed = false;

	const moved = runWrite(
		opts.idempotencyKey,
		opts.deviceId ?? null,
		requestFingerprint({ id, to }),
		() => {
			const existing = requireTaskRow(id);
			if (existing.parent_id !== null) {
				throw new WaffleValidationError("a subtask moves with its parent, not between lists");
			}
			let projectId = existing.project_id;
			let sectionId = existing.section_id;
			if (to.projectId !== undefined) projectId = to.projectId;
			if (to.sectionId !== undefined) {
				const sectionProject = requireSection(to.sectionId);
				if (
					to.projectId !== undefined &&
					sectionProject !== null &&
					to.projectId !== null &&
					to.projectId !== sectionProject
				) {
					throw new WaffleValidationError("the section belongs to a different project");
				}
				sectionId = to.sectionId;
				projectId = sectionProject;
			}
			if (sectionId !== null && to.sectionId === undefined) {
				// Moving project with no explicit section: a column of the old
				// project cannot follow the task.
				const sectionProject = requireSection(sectionId);
				if (sectionProject !== null && sectionProject !== projectId) sectionId = null;
			}
			requireProject(projectId);

			const scope: TaskScope = { projectId, sectionId, parentId: null };
			let order_key: string;
			if (to.beforeId !== undefined && to.beforeId !== null) {
				if (to.beforeId === id) throw new WaffleValidationError("cannot move a task before itself");
				const before = taskRow(to.beforeId);
				if (before === undefined) throw new WaffleNotFoundError("task to move before");
				if (before.parent_id !== null || before.archived_at !== null) {
					throw new WaffleValidationError("beforeId must be a live root task");
				}
				order_key = betweenKey(scope, id, before.order_key, before.id);
			} else {
				order_key = appendKey(scope, id);
			}

			db.prepare(
				"UPDATE tasks SET project_id = ?, section_id = ?, order_key = ?, updated_at = ? WHERE id = ?",
			).run(projectId, sectionId, order_key, now.toISOString(), id);
			// Subtasks follow the parent's project/section.
			db.prepare(
				"UPDATE tasks SET project_id = ?, section_id = ?, updated_at = ? WHERE parent_id = ?",
			).run(projectId, sectionId, now.toISOString(), id);
			writeActivity({
				now,
				kind: "task.moved",
				entityType: "task",
				entityId: id,
				payload: { from: { projectId: existing.project_id, sectionId: existing.section_id }, to: { projectId, sectionId } },
			});
			changed = true;
			return getTaskOrThrow(id);
		},
	);
	if (changed) emit("waffle-changed", {});
	return moved;
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

/** Recurse one level: the subtasks of a deleted task go with it. */
function deleteTaskRows(id: string, hard: boolean, at: string): number {
	const db = waffleDb();
	const children = db.prepare("SELECT id FROM tasks WHERE parent_id = ?").all(id) as unknown as {
		id: string;
	}[];
	let count = 0;
	for (const child of children) count += deleteTaskRows(child.id, hard, at);
	if (hard) {
		db.prepare("DELETE FROM reminders WHERE task_id = ?").run(id);
		db.prepare("DELETE FROM task_completions WHERE task_id = ?").run(id);
		db.prepare("DELETE FROM task_tags WHERE task_id = ?").run(id);
		db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
		removeRow("task", id);
	} else {
		db.prepare("UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL").run(
			at,
			at,
			id,
		);
		// An archived task must not fire: the reminder cache stops now (a hard
		// delete removes the rows outright).
		db.prepare(
			"UPDATE reminders SET next_fire_at = NULL, next_fire_occurrence = NULL, updated_at = ? WHERE task_id = ?",
		).run(at, id);
	}
	return count + 1;
}

/**
 * Delete one task. Soft (the default) archives it and its subtasks; hard
 * removes the task, its subtasks, reminders, completions, label links and
 * search row. One activity row, one event.
 */
export function deleteTask(id: string, opts: { hard?: boolean } & WriteOptions = {}): void {
	const now = opts.now ?? new Date();
	const hard = opts.hard === true;
	const db = waffleDb();
	let changed = false;

	runWrite(opts.idempotencyKey, opts.deviceId ?? null, requestFingerprint({ id, hard }), () => {
		requireTaskRow(id);
		const count = deleteTaskRows(id, hard, now.toISOString());
		writeActivity({
			now,
			kind: hard ? "task.deleted" : "task.archived",
			entityType: "task",
			entityId: id,
			payload: { hard, tasks: count },
		});
		changed = true;
	});
	if (changed) emit("waffle-changed", {});
}

// ---------------------------------------------------------------------------
// Bulk
// ---------------------------------------------------------------------------

/**
 * Apply one patch to many tasks in ONE transaction, with one activity row
 * and one event (a 500-id reschedule is one fact to the clients).
 * Returns how many live tasks were changed.
 */
export function bulkApply(ids: string[], patch: TaskPatch, opts: WriteOptions = {}): number {
	const unique = [...new Set(ids)];
	if (unique.length === 0) throw new WaffleValidationError("ids must not be empty");
	const now = opts.now ?? new Date();
	const at = now.toISOString();
	const labelIds = patch.labelIds === undefined ? undefined : validLabels(patch.labelIds);
	const db = waffleDb();
	let applied = 0;

	const count = runWrite(
		opts.idempotencyKey,
		opts.deviceId ?? null,
		requestFingerprint({ ids: unique, patch }),
		() => {
			const update = db.prepare(
				`UPDATE tasks SET project_id = ?, section_id = ?, parent_id = ?, entry_id = ?, title = ?, notes = ?, due_at = ?, due_has_time = ?, due_timezone = ?, deadline_at = ?, duration_min = ?, priority = ?, recurrence_rule = ?, recurrence_mode = ?, recurrence_dtstart = ?, completed_at = ?, completed_count = ?, uncompletable = ?, order_key = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL`,
			);
			for (const id of unique) {
				const existing = taskRow(id);
				if (existing === undefined || existing.archived_at !== null) continue;
				const columns = applyPatch(columnsFromRow(existing), patch, now);
				update.run(
					columns.project_id,
					columns.section_id,
					columns.parent_id,
					columns.entry_id,
					columns.title,
					columns.notes,
					columns.due_at,
					columns.due_has_time,
					columns.due_timezone,
					columns.deadline_at,
					columns.duration_min,
					columns.priority,
					columns.recurrence_rule,
					columns.recurrence_mode,
					columns.recurrence_dtstart,
					columns.completed_at,
					columns.completed_count,
					columns.uncompletable,
					columns.order_key,
					at,
					id,
				);
				if (labelIds !== undefined) {
					db.prepare("DELETE FROM task_tags WHERE task_id = ?").run(id);
					const insert = db.prepare("INSERT INTO task_tags (task_id, tag_id) VALUES (?, ?)");
					for (const labelId of labelIds) insert.run(id, labelId);
				}
				indexTask(getTaskOrThrow(id));
				applied += 1;
			}
			if (applied === 0) return 0;
			if (patch.dueAt !== undefined || patch.dueHasTime !== undefined) {
				// Existing reminders are re-armed; no automatic reminder is created by
				// a bulk write, because that would add one activity row per task and
				// break the "one transaction, one activity row" law.
				for (const id of unique) refreshTaskReminders(id, now);
			}
			writeActivity({
				now,
				kind: "task.bulk",
				entityType: "task",
				entityId: unique[0] ?? "",
				payload: { tasks: applied, fields: Object.keys(patch) },
			});
			return applied;
		},
	);
	if (count > 0) emit("waffle-changed", {});
	return count;
}

// ---------------------------------------------------------------------------
// Completion and recurrence advance (09.3, design §8.2)
// ---------------------------------------------------------------------------

interface CompletionRow {
	id: string;
	occurrence_at: string | null;
	completed_at: string;
}

function lastCompletion(taskId: string): CompletionRow | undefined {
	return waffleDb()
		.prepare(
			"SELECT id, occurrence_at, completed_at FROM task_completions WHERE task_id = ? ORDER BY completed_at DESC, rowid DESC LIMIT 1",
		)
		.get(taskId) as CompletionRow | undefined;
}

function sameSecond(iso: string, now: Date): boolean {
	const stamp = Date.parse(iso);
	return Number.isFinite(stamp) && Math.floor(stamp / 1000) === Math.floor(now.getTime() / 1000);
}

/** Cancel the scheduler cache for a completed occurrence (re-armed by an
 *  un-complete or by the next recurring advance). */
function cancelTaskReminders(taskId: string, at: string): void {
	waffleDb()
		.prepare(
			"UPDATE reminders SET next_fire_at = NULL, next_fire_occurrence = NULL, snoozed_until = NULL, updated_at = ? WHERE task_id = ?",
		)
		.run(at, taskId);
}

/**
 * Recompute `reminders.next_fire_at` for every reminder of one task with the
 * pure `nextFire` (design §8.2: the denormalised cache is refreshed on any
 * write that could move it). Exported as the recompute hook later segments
 * call — the scheduler (11) recomputes, tasks.ts decides WHEN.
 */
export function refreshTaskReminders(taskId: string, now: Date = new Date()): void {
	const task = getTask(taskId);
	if (task === null) return;
	const db = waffleDb();
	if (task.completedAt !== null || task.archivedAt !== null) {
		// A finished/archived occurrence has nothing left to fire.
		cancelTaskReminders(taskId, now.toISOString());
		return;
	}
	const update = db.prepare(
		"UPDATE reminders SET next_fire_at = ?, next_fire_occurrence = ?, updated_at = ? WHERE id = ?",
	);
	for (const reminder of task.reminders) {
		const next = nextFire(reminder, task, now, WAFFLE_TIME_ZONE);
		const occurrence =
			reminder.kind === "relative"
				? task.dueAt
				: reminder.kind === "absolute"
					? reminder.triggerAt
					: (next?.toISOString() ?? null);
		update.run(next?.toISOString() ?? null, occurrence, now.toISOString(), reminder.id);
	}
}

/**
 * Public reminder hook for the segments that own the other write paths
 * (11's scheduler boot, 13's assessment-created task): refresh the fire-time
 * cache and run the R1 automatic-reminder decision once. A completed or
 * archived task only has its cache cancelled.
 */
export function refreshTaskReminderRules(taskId: string, now: Date = new Date()): void {
	const task = getTask(taskId);
	if (task === null) return;
	refreshTaskReminders(taskId, now);
	if (task.completedAt === null && task.archivedAt === null) {
		ensureAutomaticReminder(task, now);
	}
}

export interface CompleteTaskOptions extends WriteOptions {
	/** `false` un-completes (the drawer's toggle); default is complete. */
	completed?: boolean;
}

/**
 * Complete a task. Non-recurring: stamp `completed_at`, write one
 * `task_completions` row, cancel the pending reminders. Recurring: write the
 * completion row for the OLD occurrence, advance `due_at` with
 * `nextOccurrence` (`fixed` after now / `completion` anchored on now), keep
 * `completed_count`, and re-arm the reminders for the new occurrence.
 * Completing twice within one wall-clock second never advances twice; an
 * `uncompletable` task is a no-op.
 */
export function completeTask(id: string, opts: CompleteTaskOptions = {}): TaskDetail {
	if (opts.completed === false) return uncompleteTask(id, opts);
	const now = opts.now ?? new Date();
	const at = now.toISOString();
	const db = waffleDb();
	let changed = false;

	const result = runWrite(
		opts.idempotencyKey,
		opts.deviceId ?? null,
		requestFingerprint({ id, completed: true }),
		() => {
			const existing = requireTaskRow(id);
			if (existing.uncompletable !== 0) return detailFromRow(existing);
			if (existing.completed_at !== null) return detailFromRow(existing);
			const previous = lastCompletion(id);
			if (previous !== undefined && sameSecond(previous.completed_at, now)) {
				// A retry inside the same second must not advance the series twice.
				return detailFromRow(existing);
			}

			const previousDue = existing.due_at;
			const columns = columnsFromRow(existing);
			let advanced: Date | null = null;
			if (existing.recurrence_rule !== null) {
				const mode = existing.recurrence_mode === "completion" ? "completion" : "fixed";
				const dtstart = existing.recurrence_dtstart ?? previousDue ?? at;
				advanced = nextOccurrence(existing.recurrence_rule, mode, now, {
					dtstart,
					timeZone: WAFFLE_TIME_ZONE,
					...(mode === "completion" ? { completedAt: now } : {}),
				});
			}

			db.prepare(
				"INSERT INTO task_completions (id, task_id, occurrence_at, completed_at, device_id) VALUES (?, ?, ?, ?, ?)",
			).run(newId(now.getTime()), id, previousDue, at, null);

			columns.completed_count += 1;
			if (advanced !== null) {
				columns.due_at = advanced.toISOString();
				columns.completed_at = null;
			} else {
				// Non-recurring — or a series this occurrence exhausted.
				columns.completed_at = at;
			}
			writeColumns(columns, id, at);

			if (columns.completed_at !== null) {
				cancelTaskReminders(id, at);
			} else {
				refreshTaskReminders(id, now);
			}
			writeActivity({
				now,
				kind: "task.completed",
				entityType: "task",
				entityId: id,
				payload: {
					occurrenceAt: previousDue,
					nextDueAt: columns.due_at,
					recurring: advanced !== null,
				},
			});
			changed = true;
			return getTaskOrThrow(id);
		},
	);
	if (changed) emit("waffle-changed", {});
	return result;
}

/**
 * Un-complete a finished task: clear `completed_at`, restore the previous
 * `due_at` from the last completion row, drop that row (the toggle undoes
 * it), and re-arm the reminders.
 */
export function uncompleteTask(id: string, opts: WriteOptions = {}): TaskDetail {
	const now = opts.now ?? new Date();
	const at = now.toISOString();
	const db = waffleDb();
	let changed = false;

	const result = runWrite(
		opts.idempotencyKey,
		opts.deviceId ?? null,
		requestFingerprint({ id, completed: false }),
		() => {
			const existing = requireTaskRow(id);
			if (existing.completed_at === null) return detailFromRow(existing);

			const previous = lastCompletion(id);
			const columns = columnsFromRow(existing);
			columns.completed_at = null;
			columns.completed_count = Math.max(0, columns.completed_count - 1);
			if (previous?.occurrence_at != null) columns.due_at = previous.occurrence_at;
			writeColumns(columns, id, at);
			if (previous !== undefined) {
				db.prepare("DELETE FROM task_completions WHERE id = ?").run(previous.id);
			}
			refreshTaskReminders(id, now);
			writeActivity({
				now,
				kind: "task.uncompleted",
				entityType: "task",
				entityId: id,
				payload: { dueAt: columns.due_at },
			});
			changed = true;
			return getTaskOrThrow(id);
		},
	);
	if (changed) emit("waffle-changed", {});
	return result;
}
