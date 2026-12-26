/**
 * Segment 23 · task 23.1 — migration 2.
 *
 * A database written by the v1 build must migrate in place: the course rows
 * survive, `courses.language` appears, and the two material tables exist
 * empty. Migration 1 is never edited, so the test builds a v1 file by hand
 * (the shipped v1 SQL) instead of pretending an older build migrated it.
 *
 * Hermetic like every waffle test: LH_DATA_DIR before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-materials-migration-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS } = await import("../config.ts");
const { MIGRATIONS, SCHEMA_VERSION } = await import("../src/server/waffle/migrations.ts");
const { migrate, resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");

const V1 = MIGRATIONS.find((migration) => migration.version === 1);
assert.ok(V1, "migration 1 exists");

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

interface ColumnInfo {
	name: string;
	type: string;
	notnull: number;
	dflt_value: string | null;
	pk: number;
}

function columns(db: DatabaseSync, table: string): ColumnInfo[] {
	return db.prepare(`PRAGMA table_info(${table})`).all() as unknown as ColumnInfo[];
}

function tableNames(db: DatabaseSync): string[] {
	return (
		db
			.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
			.all() as unknown as { name: string }[]
	).map((row) => row.name);
}

function buildV1Database(): void {
	fs.mkdirSync(PATHS.data, { recursive: true });
	const db = new DatabaseSync(PATHS.waffleDb);
	try {
		db.exec(V1?.sql ?? "");
		db.exec(
			"CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
		);
		db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?)").run(
			"2026-11-01T00:00:00.000Z",
		);
		db.prepare(
			"INSERT INTO terms (id, name, start_date, end_date, kind) VALUES ('t1', 'Semester 1', '2026-09-01', '2026-12-20', 'semester')",
		).run();
		db.prepare(
			"INSERT INTO courses (id, term_id, code, title, instructor, credits, color, notes, archived_at, created_at) VALUES ('c1', 't1', 'LQAD 2002', 'Arabic Reading', 'Ustaz', 3, NULL, NULL, NULL, '2026-11-01T00:00:00.000Z')",
		).run();
	} finally {
		db.close();
	}
}

describe("migration 2 — course material", () => {
	it("opens a v1 database, migrates it and keeps every row", async () => {
		fs.rmSync(PATHS.waffleDb, { force: true });
		buildV1Database();

		const db = waffleDb();
		assert.deepEqual(
			(db.prepare("SELECT version FROM schema_migrations ORDER BY version").all() as unknown as {
				version: number;
			}[]).map((row) => row.version),
			[1, 2, 3, 4],
		);
		assert.equal(SCHEMA_VERSION, 4);

		const course = db
			.prepare("SELECT id, code, title FROM courses WHERE id = 'c1'")
			.get() as { id: string; code: string; title: string } | undefined;
		assert.equal(course?.code, "LQAD 2002", "the v1 course row survives");
		assert.equal(course?.title, "Arabic Reading");

		const language = columns(db, "courses").find((column) => column.name === "language");
		assert.ok(language, "courses.language was added");
		assert.equal(language?.type, "TEXT");

		const schema = tableNames(db);
		assert.ok(schema.includes("materials"));
		assert.ok(schema.includes("material_segments"));
		assert.ok(
			schema.includes("class_blocks") && schema.includes("assessments"),
			"the v1 tables are untouched",
		);
		const indexes = (
			db
				.prepare("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name")
				.all() as unknown as { name: string }[]
		).map((row) => row.name);
		assert.ok(indexes.includes("materials_course"));
		assert.ok(indexes.includes("material_segments_material"));

		// Migration 4 also applies to this v1 file: the personal tracker tables
		// and the notifications link exist, empty.
		assert.ok(schema.includes("personal_items"));
		assert.ok(schema.includes("personal_events"));
		assert.ok(
			columns(db, "notifications")
				.map((column) => column.name)
				.includes("personal_item_id"),
			"notifications.personal_item_id was added",
		);
		assert.ok(indexes.includes("idx_personal_items_active"));
		assert.ok(indexes.includes("idx_personal_items_remind"));
		assert.ok(indexes.includes("idx_personal_events_item"));
		assert.equal(
			(db.prepare("SELECT COUNT(*) AS n FROM personal_items").get() as { n: number }).n,
			0,
		);

		const materialColumns = columns(db, "materials").map((column) => column.name);
		for (const name of [
			"id",
			"course_id",
			"kind",
			"title",
			"language",
			"original_name",
			"file_path",
			"text_path",
			"bytes",
			"pages",
			"status",
			"parse_error",
			"created_at",
			"updated_at",
		]) {
			assert.ok(materialColumns.includes(name), `materials.${name} exists`);
		}
		const segmentColumns = columns(db, "material_segments").map((column) => column.name);
		assert.deepEqual(segmentColumns, ["id", "material_id", "ord", "anchor", "label", "page", "text"]);

		const statusDefault = columns(db, "materials").find((column) => column.name === "status");
		assert.equal(statusDefault?.dflt_value, "'uploaded'");
		assert.equal(statusDefault?.notnull, 1);
	});

	it("is a no-op on an already-migrated database", () => {
		const db = waffleDb();
		migrate(db);
		assert.equal(
			(db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get() as { n: number }).n,
			4,
		);
	});
});
