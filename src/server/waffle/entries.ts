/**
 * ENTRIES — the capture/log store (segment 05, design §7.2, §8.1).
 *
 * One module owns every SQL statement over `entries` (and, from task 05.2,
 * the linked `tasks`/`task_tags` rows a capture creates). Routes compose
 * these functions and never contain SQL; `src/core/waffle/*` stays pure.
 *
 * THE CAPTURE WRITE IS ONE TRANSACTION (design §8.1 step 5). `createEntry`
 * parses the text, resolves the project/label vocabularies for the parser,
 * writes the entry row, the activity row, and — via `applyIdempotent` — the
 * applied key, all or nothing. Task 05.2 adds the linked task to the same
 * transaction; task 05.3 adds the search rows and the `waffle-changed`
 * emission. A retry with the same `Idempotency-Key` returns the first
 * result and writes nothing twice.
 *
 * CURSORS, NOT OFFSETS (design is explicit: never offset-based): lists are
 * ordered `created_at DESC, id DESC` and the opaque cursor encodes exactly
 * that pair, so inserting a row between two pages can never make the
 * reader see a row twice or skip one.
 *
 * SOFT DELETE sets `archived_at` (the row stays readable, design §8.1
 * step 7 "afterwards it is an archive"); HARD DELETE removes the entry, the
 * search row, and — task 05.2 — the linked task. The undo toast uses the
 * hard path inside its 10-second window.
 *
 * Time is injected (`now`) so tests are deterministic. Local parsing uses
 * `Asia/Kuala_Lumpur` and the resolved `waffle` settings (design §7.5).
 */

import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import { emit } from "../../core/events.ts";
import { buildCapture } from "../../core/waffle/capture.ts";
import { newId, orderKey } from "../../core/waffle/ids.ts";
import type { Entry, EntryKind, Task } from "../../core/waffle/types.ts";
import type { ParsedCapture } from "../../core/waffle/nlp.ts";
import { resolveWaffle } from "../../core/settings.ts";
import { readSettings } from "../../store/settings.ts";
import { writeActivity } from "./activity.ts";
import { waffleDb, withTx } from "./db.ts";
import { applyIdempotent, requestFingerprint } from "./idempotency.ts";
import { enqueueMlJob } from "./ml/queue.ts";
import { indexRow, removeRow } from "./search-index.ts";

// ---------------------------------------------------------------------------
// Errors — routes map these to 4xx; anything else is an opaque 500
// ---------------------------------------------------------------------------

/** A request the store refuses (empty text, bad cursor, …) — 400. */
export class WaffleValidationError extends Error {
	readonly status = 400;

	constructor(message: string) {
		super(message);
		this.name = "WaffleValidationError";
	}
}

/** A row that does not exist — 404. */
export class WaffleNotFoundError extends Error {
	readonly status = 404;

	constructor(what: string) {
		super(`${what} not found`);
		this.name = "WaffleNotFoundError";
	}
}

// ---------------------------------------------------------------------------
// Constants and row shapes
// ---------------------------------------------------------------------------

/** The one local zone the design pins for scheduling decisions (§7.1, §8.2). */
export const WAFFLE_TIME_ZONE = "Asia/Kuala_Lumpur";

/** `entries.source` when a caller does not say where the capture came from. */
const DEFAULT_SOURCE = "web";

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

interface EntryRow {
	id: string;
	kind: string;
	title: string;
	body: string;
	why: string | null;
	collection_id: string | null;
	source: string;
	created_at: string;
	updated_at: string;
	archived_at: string | null;
	pinned: number;
	meta: string;
}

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

/** Parse a stored JSON column, tolerating a hand-edited/corrupt value. */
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

function toEntry(row: EntryRow): Entry {
	return {
		id: row.id,
		kind: row.kind as EntryKind,
		title: row.title,
		body: row.body,
		why: row.why,
		collectionId: row.collection_id,
		source: row.source,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		archivedAt: row.archived_at,
		pinned: row.pinned !== 0,
		meta: jsonRecord(row.meta),
	};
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

const ENTRY_COLUMNS =
	"id, kind, title, body, why, collection_id, source, created_at, updated_at, archived_at, pinned, meta";
const TASK_COLUMNS =
	"id, project_id, section_id, parent_id, entry_id, title, notes, due_at, due_has_time, due_timezone, deadline_at, duration_min, priority, recurrence_rule, recurrence_mode, recurrence_dtstart, completed_at, completed_count, uncompletable, order_key, created_at, updated_at, archived_at, meta";

// ---------------------------------------------------------------------------
// Small store helpers
// ---------------------------------------------------------------------------

/** The project vocabulary the parser matches `#tokens` against. */
function projectChoices(): { id: string; name: string }[] {
	return waffleDb()
		.prepare("SELECT id, name FROM projects WHERE archived_at IS NULL ORDER BY name")
		.all() as { id: string; name: string }[];
}

/** The label vocabulary the parser matches `@tokens` against. */
function labelChoices(): { id: string; name: string }[] {
	return waffleDb().prepare("SELECT id, name FROM tags ORDER BY name").all() as {
		id: string;
		name: string;
	}[];
}

function entryRow(id: string): EntryRow | undefined {
	return waffleDb()
		.prepare(`SELECT ${ENTRY_COLUMNS} FROM entries WHERE id = ?`)
		.get(id) as EntryRow | undefined;
}

/** Search text of an entry: title + body + why + tag names + collection
 *  name, with kind and collection in `extra` (design §7.3, brief 05.3). */
function indexEntry(entry: Entry): void {
	const db = waffleDb();
	const collection =
		entry.collectionId === null
			? ""
			: ((db.prepare("SELECT name FROM collections WHERE id = ?").get(entry.collectionId) as
					| { name: string }
					| undefined)?.name ?? "");
	const tags = db
		.prepare(
			"SELECT t.name AS name FROM tags t JOIN entry_tags et ON et.tag_id = t.id WHERE et.entry_id = ? ORDER BY t.name",
		)
		.all(entry.id) as unknown as { name: string }[];
	indexRow({
		ownerType: "entry",
		ownerId: entry.id,
		title: entry.title,
		body: [entry.body, entry.why ?? ""].filter((part) => part !== "").join("\n"),
		extra: [entry.kind, collection, ...tags.map((tag) => tag.name)]
			.filter((part) => part !== "")
			.join(" "),
	});
}


// ---------------------------------------------------------------------------
// Cursors — created_at DESC, id DESC (never offset-based)
// ---------------------------------------------------------------------------

/** The opaque cursor: the last row's `(created_at, id)` pair. */
function encodeCursor(createdAt: string, id: string): string {
	return Buffer.from(`${createdAt}\n${id}`, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): { createdAt: string; id: string } {
	let decoded: string;
	try {
		decoded = Buffer.from(cursor, "base64url").toString("utf8");
	} catch {
		throw new WaffleValidationError("cursor is not valid base64url");
	}
	const split = decoded.indexOf("\n");
	if (split <= 0 || split === decoded.length - 1) {
		throw new WaffleValidationError("cursor does not encode (created_at, id)");
	}
	return { createdAt: decoded.slice(0, split), id: decoded.slice(split + 1) };
}

// ---------------------------------------------------------------------------
// createEntry — the one write that must never fail or duplicate
// ---------------------------------------------------------------------------

export interface CreateEntryInput {
	text: string;
	chip?: EntryKind | null;
	source?: string;
	idempotencyKey: string;
	deviceId?: string;
	now?: Date;
}

export interface CreateEntryResult {
	entry: Entry;
	task: Task | null;
	parsed: ParsedCapture;
}

/** Parse + write the entry rows. Runs INSIDE `applyIdempotent`'s transaction. */
function createEntryRows(input: {
	text: string;
	chip: EntryKind | null;
	source: string;
	deviceId: string | null;
	now: Date;
}): CreateEntryResult {
	const settings = resolveWaffle(readSettings());
	const built = buildCapture({
		text: input.text,
		chip: input.chip,
		ctx: {
			now: input.now,
			timeZone: WAFFLE_TIME_ZONE,
			projects: projectChoices(),
			labels: labelChoices(),
			smartDates: settings.smartDates,
		},
	});

	const db = waffleDb();
	const entryId = newId(input.now.getTime());
	const at = input.now.toISOString();
	// Design §8.1 step 5: `entries.meta` holds the parser snapshot (for the
	// client's token highlight) and the source device — nothing load-bearing.
	const meta = { parsed: built.parsed, deviceId: input.deviceId };

	db.prepare(
		`INSERT INTO entries (${ENTRY_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		entryId,
		built.kind,
		built.parsed.title,
		"",
		null,
		null,
		input.source,
		at,
		at,
		null,
		0,
		JSON.stringify(meta),
	);

	// Task 05.2: an actionable capture also creates the linked task, in the
	// SAME transaction (design §8.1 step 4: "one box, two rows"). Reminders
	// are deliberately NOT created here — segment 09/11 own automatic
	// reminders; the parser's `reminderOffsetMin` stays in the response only.
	let task: Task | null = null;
	if (built.actionable) {
		const taskId = newId(input.now.getTime());
		db.prepare(
			`INSERT INTO tasks (${TASK_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			taskId,
			built.parsed.projectId,
			null,
			null,
			entryId,
			built.parsed.title,
			"",
			built.parsed.dueAt,
			built.parsed.dueHasTime ? 1 : 0,
			built.parsed.dueHasTime ? WAFFLE_TIME_ZONE : null,
			null,
			null,
			built.parsed.priority,
			built.parsed.recurrenceRule,
			built.parsed.recurrenceMode,
			built.parsed.recurrenceRule === null ? null : built.parsed.dueAt,
			null,
			0,
			0,
			orderKey(null, null),
			at,
			at,
			null,
			"{}",
		);
		const tag = db.prepare("INSERT INTO task_tags (task_id, tag_id) VALUES (?, ?)");
		for (const labelId of built.parsed.labelIds) tag.run(taskId, labelId);
		const taskRow = db
			.prepare(`SELECT ${TASK_COLUMNS} FROM tasks WHERE id = ?`)
			.get(taskId) as TaskRow | undefined;
		if (taskRow === undefined) throw new Error("task insert did not persist");
		task = toTask(taskRow);
	}

	const row = entryRow(entryId);
	if (row === undefined) throw new Error("entry insert did not persist");
	const entryRecord = toEntry(row);

	// Design §8.1 step 5: `search_index` is updated for each row in the
	// same transaction.
	indexEntry(entryRecord);
	if (task !== null) {
		indexRow({
			ownerType: "task",
			ownerId: task.id,
			title: task.title,
			body: task.notes,
			extra: "",
		});
	}

	writeActivity({
		now: input.now,
		deviceId: input.deviceId,
		kind: "entry.created",
		entityType: "entry",
		entityId: entryId,
		payload: { kind: built.kind, source: input.source, ...(task === null ? {} : { taskId: task.id }) },
	});

	return { entry: entryRecord, task, parsed: built.parsed };
}

/**
 * Create one capture. The text is always recorded as an `entries` row (the
 * log is the truth); an actionable capture ALSO creates the linked task in
 * the same transaction (task 05.2). A replay of the same
 * `(deviceId, idempotencyKey)` returns the first result unchanged and
 * writes nothing.
 */
export function createEntry(input: CreateEntryInput): CreateEntryResult {
	const now = input.now ?? new Date();
	const deviceId = input.deviceId ?? null;
	const source = input.source ?? DEFAULT_SOURCE;
	const chip = input.chip ?? null;
	const fingerprint = requestFingerprint({ text: input.text, chip, source });

	// The event fires ONCE per successful mutation — entry + task is one
	// object to the user — and never for an idempotent replay, which wrote
	// nothing (`applied` is only set inside the transaction body).
	let applied = false;
	const result = applyIdempotent<CreateEntryResult>(
		input.idempotencyKey,
		deviceId,
		() => {
			applied = true;
			return createEntryRows({ text: input.text, chip, source, deviceId, now });
		},
		fingerprint,
	);
	if (applied) {
		emit("waffle-changed", {});
		// WAFFLE CORE (segment 08, design §8.1 step 5): the capture queues its
		// embedding, and an actionable capture queues the task's too. This is
		// the ONE hook segment 08 adds to 05's file (authorised ownership
		// exception, recorded in docs/superpowers/progress/seg/08-ml-worker.md).
		// It runs AFTER the idempotent transaction, so a queue failure can
		// never fail the save (design §10.2: a worker failure leaves the entry
		// unembedded, never loses it).
		try {
			enqueueMlJob({ kind: "embed", ownerType: "entry", ownerId: result.entry.id });
			if (result.task !== null) {
				enqueueMlJob({ kind: "embed", ownerType: "task", ownerId: result.task.id });
			}
		} catch (error) {
			console.error("[waffle] capture embedding enqueue failed (entry kept):", error);
		}
	}
	return result;
}

// ---------------------------------------------------------------------------
// list / get / update / delete
// ---------------------------------------------------------------------------

export interface ListEntriesQuery {
	cursor?: string;
	limit?: number;
	kind?: EntryKind;
	collectionId?: string;
	/** Additive: `false` drops archived rows. Lists include them otherwise
	 *  (design: only `?includeArchived=0` filters them out). */
	includeArchived?: boolean;
}

export interface ListEntriesResult {
	entries: Entry[];
	next: string | null;
}

/** A page of the log, newest first. */
export function listEntries(q: ListEntriesQuery): ListEntriesResult {
	const limit = Math.max(1, Math.min(Math.trunc(q.limit ?? DEFAULT_LIST_LIMIT), MAX_LIST_LIMIT));
	const where: string[] = [];
	const params: (string | number)[] = [];

	if (q.kind !== undefined) {
		where.push("kind = ?");
		params.push(q.kind);
	}
	if (q.collectionId !== undefined) {
		where.push("collection_id = ?");
		params.push(q.collectionId);
	}
	if (q.includeArchived === false) where.push("archived_at IS NULL");
	if (q.cursor !== undefined) {
		const cursor = decodeCursor(q.cursor);
		where.push("(created_at < ? OR (created_at = ? AND id < ?))");
		params.push(cursor.createdAt, cursor.createdAt, cursor.id);
	}

	const sql = [
		`SELECT ${ENTRY_COLUMNS} FROM entries`,
		where.length > 0 ? `WHERE ${where.join(" AND ")}` : "",
		"ORDER BY created_at DESC, id DESC",
		"LIMIT ?",
	].join(" ");
	// One extra row tells us whether another page exists without a COUNT.
	const rows = waffleDb()
		.prepare(sql)
		.all(...params, limit + 1) as unknown as EntryRow[];
	const page = rows.slice(0, limit);
	const last = page.at(-1);
	return {
		entries: page.map(toEntry),
		next: rows.length > limit && last !== undefined ? encodeCursor(last.created_at, last.id) : null,
	};
}

/** The compact linked-task projection the entries LIST carries (segment 26,
 *  task 26.1): the Inbox badge needs only these three fields, so the list
 *  never ships whole task rows. */
export interface EntryTaskLink {
	id: string;
	completedAt: string | null;
	dueAt: string | null;
}

/**
 * The linked tasks for ONE page of entries, keyed by `entry_id`.
 *
 * ONE query for the whole page (never N+1). A capture creates at most one
 * root task, but an academic row may also point at the same entry, so the
 * oldest link wins — the capture's own task, not a later derivative.
 */
export function entryTaskLinks(entryIds: readonly string[]): Map<string, EntryTaskLink> {
	const links = new Map<string, EntryTaskLink>();
	if (entryIds.length === 0) return links;
	const placeholders = entryIds.map(() => "?").join(", ");
	const rows = waffleDb()
		.prepare(
			`SELECT id, entry_id, completed_at, due_at FROM tasks WHERE entry_id IN (${placeholders}) ORDER BY created_at, id`,
		)
		.all(...entryIds) as unknown as {
		id: string;
		entry_id: string | null;
		completed_at: string | null;
		due_at: string | null;
	}[];
	for (const row of rows) {
		if (row.entry_id === null || links.has(row.entry_id)) continue;
		links.set(row.entry_id, {
			id: row.id,
			completedAt: row.completed_at,
			dueAt: row.due_at,
		});
	}
	return links;
}

/** One entry, archived or not (`GET [id]` returns archived rows with the
 *  stamp set; only lists can filter them out). */
export function getEntry(id: string): Entry | null {
	const row = entryRow(id);
	return row === undefined ? null : toEntry(row);
}

export interface UpdateEntryPatch {
	title?: string;
	body?: string;
	why?: string | null;
	collectionId?: string | null;
}

/** Patch the editable words of an entry. Writes an activity row and — task
 *  05.3 — re-indexes it; the event fires once. */
export function updateEntry(id: string, patch: UpdateEntryPatch): Entry {
	const db = waffleDb();
	const now = new Date();
	const at = now.toISOString();
	let changed = false;

	const updated = withTx(db, () => {
		const existing = entryRow(id);
		if (existing === undefined) throw new WaffleNotFoundError("entry");

		const sets: string[] = [];
		const params: (string | null)[] = [];
		if (patch.title !== undefined) {
			if (patch.title.trim() === "") throw new WaffleValidationError("title must not be empty");
			sets.push("title = ?");
			params.push(patch.title);
		}
		if (patch.body !== undefined) {
			sets.push("body = ?");
			params.push(patch.body);
		}
		if (patch.why !== undefined) {
			sets.push("why = ?");
			params.push(patch.why);
		}
		if (patch.collectionId !== undefined) {
			sets.push("collection_id = ?");
			params.push(patch.collectionId);
		}
		if (sets.length === 0) return toEntry(existing);
		changed = true;
		sets.push("updated_at = ?");
		params.push(at);
		db.prepare(`UPDATE entries SET ${sets.join(", ")} WHERE id = ?`).run(...params, id);

		writeActivity({
			now,
			deviceId: null,
			kind: "entry.updated",
			entityType: "entry",
			entityId: id,
			payload: { fields: Object.keys(patch) },
		});

		const row = entryRow(id);
		if (row === undefined) throw new Error("entry update did not persist");
		const entry = toEntry(row);
		indexEntry(entry);
		return entry;
	});

	if (changed) emit("waffle-changed", {});
	return updated;
}

/**
 * Delete an entry. Soft (the default) stamps `archived_at`; hard removes
 * the row, the linked task and everything hanging off both (tags, reminders,
 * completions, attachments and their bytes), and — task 05.3 — the search
 * row. Both write one activity row.
 */
export function deleteEntry(id: string, opts: { hard?: boolean } = {}): void {
	const db = waffleDb();
	const now = new Date();
	const at = now.toISOString();
	const hard = opts.hard === true;

	withTx(db, () => {
		const existing = entryRow(id);
		if (existing === undefined) throw new WaffleNotFoundError("entry");

		if (hard) {
			const taskIds = (
				db.prepare("SELECT id FROM tasks WHERE entry_id = ?").all(id) as unknown as {
					id: string;
				}[]
			).map((row) => row.id);
			// The tasks' dependent rows go with them: an armed reminder would
			// otherwise fire for a task that no longer exists, and completions
			// would be orphan history.
			for (const taskId of taskIds) {
				db.prepare("DELETE FROM task_tags WHERE task_id = ?").run(taskId);
				db.prepare("DELETE FROM reminders WHERE task_id = ?").run(taskId);
				db.prepare("DELETE FROM task_completions WHERE task_id = ?").run(taskId);
			}
			// Attachments owned by the entry or its tasks: collect the relative
			// paths before the rows go, so the bytes can follow them. Raw SQL
			// here on purpose — media.ts imports this module.
			const taskMedia =
				taskIds.length === 0 ? "" : ` OR (owner_type = 'task' AND owner_id IN (${taskIds.map(() => "?").join(", ")}))`;
			const mediaWhere = `(owner_type = 'entry' AND owner_id = ?)${taskMedia}`;
			const mediaPaths = (
				db.prepare(`SELECT path FROM media WHERE ${mediaWhere}`).all(id, ...taskIds) as unknown as {
					path: string;
				}[]
			).map((row) => row.path);
			db.prepare(`DELETE FROM media WHERE ${mediaWhere}`).run(id, ...taskIds);
			db.prepare("DELETE FROM tasks WHERE entry_id = ?").run(id);
			db.prepare("DELETE FROM entries WHERE id = ?").run(id);
			for (const relative of mediaPaths) {
				fs.rmSync(path.join(PATHS.waffleMedia, relative), { force: true });
			}
			for (const taskId of taskIds) removeRow("task", taskId);
			removeRow("entry", id);
			writeActivity({
				now,
				deviceId: null,
				kind: "entry.deleted",
				entityType: "entry",
				entityId: id,
				payload: { hard: true, taskIds },
			});
			return;
		}

		db.prepare("UPDATE entries SET archived_at = ?, updated_at = ? WHERE id = ?").run(at, at, id);
		// Undo is "remove both rows"; after the window, the archive is both
		// rows too (design §8.1 step 7) — the task must not linger in Today.
		db.prepare(
			"UPDATE tasks SET archived_at = ?, updated_at = ? WHERE entry_id = ? AND archived_at IS NULL",
		).run(at, at, id);
		writeActivity({
			now,
			deviceId: null,
			kind: "entry.archived",
			entityType: "entry",
			entityId: id,
			payload: { hard: false },
		});
	});

	emit("waffle-changed", {});
}
