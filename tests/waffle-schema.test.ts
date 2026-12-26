/**
 * Segment 02 · task 02.2 — the design §7.2 schema v1, verbatim: every table
 * and every index, including the one external-content FTS5 index over
 * `search_index` and the partial `reminders(next_fire_at)` index.
 *
 * Same data-dir seam rule as waffle-db.test.ts: LH_DATA_DIR is set before
 * the first import that binds paths; this file owns its own process.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-schema-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { migrate, resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");

/** Every table design §7.2 creates, with its columns in declaration order. */
const TABLES: Record<string, string[]> = {
	entries: [
		"id", "kind", "title", "body", "why", "collection_id", "source", "created_at",
		"updated_at", "archived_at", "pinned", "meta",
	],
	collections: ["id", "name", "sort", "created_at"],
	media: [
		"id", "owner_type", "owner_id", "kind", "path", "mime", "bytes", "duration_ms",
		"ocr_text", "transcript", "ocr_state", "created_at",
	],
	entry_links: ["from_entry_id", "to_entry_id", "relation", "created_at"],
	tags: ["id", "name", "color"],
	entry_tags: ["entry_id", "tag_id"],
	search_index: ["rowid", "owner_type", "owner_id", "title", "body", "extra"],
	projects: ["id", "parent_id", "kind", "name", "color", "sort", "archived_at", "created_at"],
	sections: ["id", "project_id", "name", "sort"],
	tasks: [
		"id", "project_id", "section_id", "parent_id", "entry_id", "title", "notes", "due_at",
		"due_has_time", "due_timezone", "deadline_at", "duration_min", "priority",
		"recurrence_rule", "recurrence_mode", "recurrence_dtstart", "completed_at",
		"completed_count", "uncompletable", "order_key", "created_at", "updated_at",
		"archived_at", "meta",
	],
	reminders: [
		"id", "task_id", "kind", "trigger_at", "offset_min", "rrule", "rrule_dtstart",
		"place_label", "latitude", "longitude", "radius_m", "enabled", "next_fire_at",
		"next_fire_occurrence", "snoozed_until", "last_fired_at", "fire_count",
		"created_at", "updated_at",
	],
	task_completions: ["id", "task_id", "occurrence_at", "completed_at", "device_id"],
	task_tags: ["task_id", "tag_id"],
	activity: ["id", "at", "device_id", "kind", "entity_type", "entity_id", "payload"],
	saved_views: ["id", "name", "surface", "config", "sort", "pinned"],
	terms: ["id", "name", "start_date", "end_date", "kind"],
	courses: [
		"id", "term_id", "code", "title", "instructor", "credits", "color", "notes",
		"archived_at", "created_at", "language",
	],
	class_blocks: [
		"id", "course_id", "weekday", "start_min", "end_min", "room", "kind", "valid_from",
		"valid_to", "gcal_event_id",
	],
	assessments: [
		"id", "course_id", "title", "kind", "due_at", "deadline_at", "weight_pct",
		"max_score", "score", "status", "task_id", "notes", "created_at", "updated_at",
	],
	readings: ["id", "course_id", "title", "source", "pages", "due_at", "status", "entry_id"],
	lectures: ["id", "course_id", "on_date", "topic", "session_id", "source_id", "entry_id"],
	embeddings: ["owner_type", "owner_id", "model", "dim", "vec", "text_hash", "updated_at"],
	ml_jobs: ["id", "kind", "owner_type", "owner_id", "state", "attempts", "last_error", "created_at", "updated_at"],
	model_state: ["key", "value"],
	gcal_state: ["id", "calendar_id", "sync_token", "last_full_sync_at", "last_poll_at", "status", "error"],
	gcal_events: [
		"event_id", "calendar_id", "task_id", "etag", "updated", "status", "summary",
		"start_at", "end_at", "all_day", "raw",
	],
	notifications: [
		"id", "device_id", "task_id", "reminder_id", "title", "body", "fire_at",
		"delivered_at", "acked_at", "action", "personal_item_id",
	],
	client_ops: ["idempotency_key", "device_id", "applied_at", "result"],
	sync_state: ["key", "value"],
	personal_items: [
		"id", "name", "note", "kind", "interval_days", "remind", "remind_hour",
		"last_done_at", "next_remind_at", "last_reminded_for", "archived_at",
		"created_at", "updated_at",
	],
	personal_events: ["id", "item_id", "done_at", "note", "device_id", "created_at"],
};

interface IndexRow {
	name: string;
	unique: number;
	origin: string;
	partial: number;
}

function indexesOf(db: DatabaseSync, table: string): IndexRow[] {
	return db.prepare(`PRAGMA index_list(${JSON.stringify(table)})`).all() as unknown as IndexRow[];
}

function indexColumns(db: DatabaseSync, index: string): { name: string; desc: number }[] {
	return db
		.prepare(`PRAGMA index_xinfo(${JSON.stringify(index)})`)
		.all()
		.filter((row) => (row as { key: number }).key === 1)
		.map((row) => ({
			name: (row as { name: string }).name,
			desc: (row as { desc: number }).desc,
		}));
}

/** Find an index on `table` whose key columns are exactly `columns`. */
function hasIndex(db: DatabaseSync, table: string, columns: string[]): boolean {
	return indexesOf(db, table).some((index) => {
		const found = indexColumns(db, index.name).map((column) => column.name);
		return found.length === columns.length && found.every((name, i) => name === columns[i]);
	});
}

const db = (): DatabaseSync => waffleDb();

before(() => {
	// First touch creates and migrates the file; every assertion below reads
	// that one migrated schema.
	db();
});

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

describe("schema v1 tables", () => {
	for (const [table, columns] of Object.entries(TABLES)) {
		it(`${table} has exactly the design's columns`, () => {
			const found = db()
				.prepare(`PRAGMA table_info(${JSON.stringify(table)})`)
				.all()
				.map((row) => (row as { name: string }).name);
			assert.deepEqual(found, columns);
		});
	}

	it("every design table exists", () => {
		const tables = db()
			.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
			.all()
			.map((row) => (row as { name: string }).name);
		for (const table of Object.keys(TABLES)) assert.ok(tables.includes(table), table);
	});
});

describe("schema v1 constraints", () => {
	it("tasks.priority is CHECKed to 1..4", () => {
		assert.throws(() =>
			db()
				.prepare(
					"INSERT INTO tasks (id, title, priority, order_key, created_at, updated_at) VALUES (?,?,?,?,?,?)",
				)
				.run("t-bad", "bad", 9, "a", "2026-11-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z"),
		);
	});

	it("class_blocks.weekday is CHECKed to 1..7", () => {
		assert.throws(() =>
			db()
				.prepare(
					"INSERT INTO class_blocks (id, course_id, weekday, start_min, end_min) VALUES (?,?,?,?,?)",
				)
				.run("cb-bad", "c1", 8, 600, 660),
		);
	});

	it("gcal_state is a one-row table (CHECK id = 1)", () => {
		assert.throws(() =>
			db().prepare("INSERT INTO gcal_state (id, status) VALUES (?, ?)").run(2, "disconnected"),
		);
	});

	it("search_index rejects a duplicate (owner_type, owner_id)", () => {
		db()
			.prepare("INSERT INTO search_index (owner_type, owner_id, title) VALUES (?,?,?)")
			.run("entry", "e-dup", "first");
		assert.throws(() =>
			db()
				.prepare("INSERT INTO search_index (owner_type, owner_id, title) VALUES (?,?,?)")
				.run("entry", "e-dup", "second"),
		);
	});
});

describe("schema v1 indexes", () => {
	it("tasks (completed_at, due_at)", () => {
		assert.ok(hasIndex(db(), "tasks", ["completed_at", "due_at"]));
	});
	it("tasks (project_id, section_id, order_key)", () => {
		assert.ok(hasIndex(db(), "tasks", ["project_id", "section_id", "order_key"]));
	});
	it("tasks (parent_id)", () => {
		assert.ok(hasIndex(db(), "tasks", ["parent_id"]));
	});
	it("reminders (task_id)", () => {
		assert.ok(hasIndex(db(), "reminders", ["task_id"]));
	});
	it("entries (created_at DESC)", () => {
		const index = indexesOf(db(), "entries").find((row) => {
			const columns = indexColumns(db(), row.name);
			return columns.length === 1 && columns[0]?.name === "created_at" && columns[0]?.desc === 1;
		});
		assert.ok(index, "a single-column descending index on entries(created_at)");
	});
	it("entries (kind)", () => {
		assert.ok(hasIndex(db(), "entries", ["kind"]));
	});
	it("media (owner_type, owner_id)", () => {
		assert.ok(hasIndex(db(), "media", ["owner_type", "owner_id"]));
	});
	it("assessments (course_id, due_at)", () => {
		assert.ok(hasIndex(db(), "assessments", ["course_id", "due_at"]));
	});
	it("class_blocks (course_id)", () => {
		assert.ok(hasIndex(db(), "class_blocks", ["course_id"]));
	});
	it("ml_jobs (state, created_at)", () => {
		assert.ok(hasIndex(db(), "ml_jobs", ["state", "created_at"]));
	});
	it("notifications (device_id, fire_at)", () => {
		assert.ok(hasIndex(db(), "notifications", ["device_id", "fire_at"]));
	});
	it("notifications (personal_item_id) is PARTIAL", () => {
		const partial = indexesOf(db(), "notifications").find(
			(row) => row.partial === 1 && indexColumns(db(), row.name)[0]?.name === "personal_item_id",
		);
		assert.ok(partial, "the partial personal-notification index exists");
		const sql = (
			db()
				.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
				.get(partial.name) as { sql: string }
		).sql;
		assert.match(sql, /WHERE\s+personal_item_id\s+IS\s+NOT\s+NULL/i);
	});
	it("reminders (next_fire_at) is PARTIAL: WHERE enabled = 1", () => {
		const partial = indexesOf(db(), "reminders").find(
			(row) => row.partial === 1 && indexColumns(db(), row.name)[0]?.name === "next_fire_at",
		);
		assert.ok(partial, "the partial reminders index exists");
		const sql = (
			db()
				.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
				.get(partial.name) as { sql: string }
		).sql;
		assert.match(sql, /WHERE\s+enabled\s*=\s*1/i);
	});

	it("personal_items (archived_at, created_at)", () => {
		assert.ok(hasIndex(db(), "personal_items", ["archived_at", "created_at"]));
	});
	it("personal_events (item_id, done_at DESC)", () => {
		const index = indexesOf(db(), "personal_events").find((row) => {
			const columns = indexColumns(db(), row.name);
			return (
				columns.length === 2 &&
				columns[0]?.name === "item_id" &&
				columns[1]?.name === "done_at" &&
				columns[1]?.desc === 1
			);
		});
		assert.ok(index, "a descending (item_id, done_at) index");
	});
	it("personal_items (next_remind_at) is PARTIAL", () => {
		const partial = indexesOf(db(), "personal_items").find(
			(row) => row.partial === 1 && indexColumns(db(), row.name)[0]?.name === "next_remind_at",
		);
		assert.ok(partial, "the partial personal reminder index exists");
		const sql = (
			db()
				.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
				.get(partial.name) as { sql: string }
		).sql;
		assert.match(sql, /WHERE\s+archived_at\s+IS\s+NULL\s+AND\s+next_remind_at\s+IS\s+NOT\s+NULL/i);
	});
});

describe("search_index + search_fts", () => {
	it("search_fts is the external-content FTS5 table over search_index", () => {
		const row = db()
			.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'search_fts'")
			.get() as { sql: string } | undefined;
		assert.ok(row, "the virtual table exists");
		assert.match(row.sql, /USING\s+fts5/i);
		assert.match(row.sql, /content\s*=\s*'search_index'/i);
		assert.match(row.sql, /content_rowid\s*=\s*'rowid'/i);
		assert.match(row.sql, /tokenize\s*=\s*"unicode61 remove_diacritics 0"/i);
		assert.match(row.sql, /prefix\s*=\s*'2 3'/i);
	});

	it("a rebuild makes an inserted search_index row findable", () => {
		db()
			.prepare(
				"INSERT INTO search_index (owner_type, owner_id, title, body, extra) VALUES (?,?,?,?,?)",
			)
			.run("entry", "e-fts", "Dentist appointment", "call the dentist tomorrow", "kind=capture");
		db().exec("INSERT INTO search_fts(search_fts) VALUES('rebuild')");
		const hits = db()
			.prepare("SELECT rowid FROM search_fts WHERE search_fts MATCH ?")
			.all("dentist") as { rowid: number }[];
		assert.equal(hits.length, 1);
		const row = db()
			.prepare("SELECT owner_id FROM search_index WHERE rowid = ?")
			.get(hits[0]!.rowid) as { owner_id: string };
		assert.equal(row.owner_id, "e-fts");
	});

	it("remove_diacritics 0 keeps accented spellings distinct", () => {
		db()
			.prepare("INSERT INTO search_index (owner_type, owner_id, title) VALUES (?,?,?)")
			.run("entry", "e-accent", "café");
		db().exec("INSERT INTO search_fts(search_fts) VALUES('rebuild')");
		const accented = db()
			.prepare("SELECT rowid FROM search_fts WHERE search_fts MATCH ?")
			.all("café");
		const plain = db()
			.prepare("SELECT rowid FROM search_fts WHERE search_fts MATCH ?")
			.all("cafe");
		assert.equal(accented.length, 1, "the accented word matches itself");
		assert.equal(plain.length, 0, "remove_diacritics 0 means plain 'cafe' does not match 'café'");
	});

	it("a second migrate run preserves the data (idempotent, never destructive)", () => {
		const before = db().prepare("SELECT COUNT(*) AS n FROM search_index").get() as { n: number };
		migrate(db());
		const afterCount = db().prepare("SELECT COUNT(*) AS n FROM search_index").get() as { n: number };
		assert.equal(afterCount.n, before.n);
	});
});
