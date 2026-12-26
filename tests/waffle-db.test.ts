/**
 * Segment 02 · task 02.1 — the waffle database module and migration runner.
 *
 * The data-dir seam (config.ts) is evaluated at MODULE LOAD, so LH_DATA_DIR
 * must be set BEFORE the first import of anything that binds paths. This
 * file sets it at the top, then dynamically imports the modules under test;
 * node's test runner gives each test FILE its own process, so the fixed path
 * cannot leak into another file's tests.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-db-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS } = await import("../config.ts");
const { migrate, resetWaffleDbForTest, waffleDb, withTx } = await import("../src/server/waffle/db.ts");
const { MIGRATIONS, SCHEMA_VERSION } = await import("../src/server/waffle/migrations.ts");

const currentVersion = (db: DatabaseSync): number => {
	const row = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as
		| { version: number | null }
		| undefined;
	return row?.version ?? 0;
};

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

describe("config paths", () => {
	it("hangs the four waffle paths under PATHS.data", () => {
		assert.equal(PATHS.waffleDb, path.join(DATA_DIR, "waffle.db"));
		assert.equal(PATHS.waffleMedia, path.join(DATA_DIR, "media"));
		assert.equal(PATHS.waffleBackups, path.join(DATA_DIR, "backups"));
		assert.equal(PATHS.waffleModels, path.join(DATA_DIR, "models"));
	});
});

describe("waffleDb()", () => {
	it("creates the database file and the three data subdirectories", () => {
		const db = waffleDb();
		assert.equal(db.isOpen, true);
		assert.ok(fs.existsSync(PATHS.waffleDb), "data/waffle.db exists");
		for (const dir of [PATHS.waffleMedia, PATHS.waffleBackups, PATHS.waffleModels]) {
			assert.ok(fs.statSync(dir).isDirectory(), `${dir} is a directory`);
		}
	});

	it("sets every pragma on open", () => {
		const db = waffleDb();
		const pragma = (name: string) =>
			db.prepare(`PRAGMA ${name}`).get() as Record<string, string | number>;
		assert.equal(pragma("journal_mode").journal_mode, "wal");
		assert.equal(pragma("synchronous").synchronous, 1, "synchronous = NORMAL (1)");
		assert.equal(pragma("busy_timeout").timeout, 5000);
		assert.equal(pragma("foreign_keys").foreign_keys, 1);
		assert.equal(pragma("mmap_size").mmap_size, 67_108_864);
	});

	it("migrates once, and running migrate again is a no-op", () => {
		const db = waffleDb();
		assert.equal(currentVersion(db), SCHEMA_VERSION);
		const rowsBefore = db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get() as {
			n: number;
		};
		migrate(db);
		migrate(db);
		const rowsAfter = db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get() as {
			n: number;
		};
		assert.equal(rowsAfter.n, rowsBefore.n, "no migration row is applied twice");
		assert.equal(currentVersion(db), SCHEMA_VERSION);
	});

	it("is SQLite with FTS5 compiled in", () => {
		const db = waffleDb();
		const version = db.prepare("SELECT sqlite_version() AS v").get() as { v: string };
		assert.match(version.v, /^3\./);
		const fts = db
			.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS f")
			.get() as { f: number };
		assert.equal(fts.f, 1, "FTS5 is compiled into the runtime");
	});

	it("refuses a schema newer than this build, leaving the file untouched", () => {
		const file = path.join(DATA_DIR, "newer.db");
		const db = new DatabaseSync(file);
		db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
		db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(
			SCHEMA_VERSION + 1,
			"2026-11-01T00:00:00.000Z",
		);
		assert.throws(
			() => migrate(db),
			(error: unknown) =>
				error instanceof Error && error.message === "waffle schema is newer than this build",
		);
		db.close();

		const reopened = new DatabaseSync(file);
		const tables = reopened
			.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'entries'")
			.all();
		assert.equal(tables.length, 0, "no migration ran");
		const versions = (
			reopened.prepare("SELECT version FROM schema_migrations ORDER BY version").all() as {
				version: number;
			}[]
		).map((row) => row.version);
		assert.deepEqual(versions, [SCHEMA_VERSION + 1], "the recorded version is untouched");
		reopened.close();
	});

	it("publishes migrations in strictly increasing version order with no duplicates", () => {
		let previous = -Infinity;
		for (const migration of MIGRATIONS) {
			assert.ok(migration.version > previous, `version ${migration.version} increases`);
			previous = migration.version;
		}
		assert.equal(SCHEMA_VERSION, MIGRATIONS.at(-1)?.version ?? 0);
	});
});

describe("withTx", () => {
	it("commits the callback's work", () => {
		const db = waffleDb();
		withTx(db, () => {
			db.exec("CREATE TABLE tx_commit_probe (x INTEGER)");
		});
		const found = db
			.prepare("SELECT name FROM sqlite_master WHERE name = 'tx_commit_probe'")
			.all();
		assert.equal(found.length, 1);
	});

	it("rolls back and rethrows when the callback throws", () => {
		const db = waffleDb();
		assert.throws(
			() =>
				withTx(db, () => {
					db.exec("CREATE TABLE tx_rollback_probe (x INTEGER)");
					throw new Error("boom");
				}),
			/boom/,
		);
		const found = db
			.prepare("SELECT name FROM sqlite_master WHERE name = 'tx_rollback_probe'")
			.all();
		assert.equal(found.length, 0, "the rolled-back table does not exist");
		assert.equal(db.isTransaction, false, "no dangling transaction");
	});
});

describe("resetWaffleDbForTest()", () => {
	it("closes the singleton so the next call reopens the file", () => {
		const first = waffleDb();
		resetWaffleDbForTest();
		assert.equal(first.isOpen, false, "the old handle is closed");
		const second = waffleDb();
		assert.notEqual(second, first, "a fresh handle is handed out");
		assert.equal(second.isOpen, true);
	});
});
