/**
 * THE WAFFLE DATABASE (segment 02, design §7.1): the ONE place that opens
 * `data/waffle.db`, applies its pragmas, runs the forward-only migrations,
 * and hands out the single `DatabaseSync` handle.
 *
 * ONE WRITER: only the host process opens this file. Routes compose
 * src/server/waffle/*; `src/core/waffle/*` is pure and never imports
 * node:sqlite. The ML worker never touches the database.
 *
 * WHY globalThis (the turn-liveness/events discipline): Next compiles each
 * route as its own module entry, so module-level state forks — the page
 * render, GET /api/waffle/entries and POST /api/waffle/entries would each
 * open a private connection if the singleton were a module local. The
 * handle lives on globalThis so every entry in this process shares it.
 *
 * SYNCHRONOUS BY DESIGN: `node:sqlite`'s DatabaseSync is synchronous and
 * these statements are cheap; do not wrap any of this in promises.
 *
 * MIGRATIONS are recorded in the `schema_migrations` table (version,
 * applied_at), not `PRAGMA user_version`: the table survives a
 * VACUUM INTO snapshot, carries the application time for the host log, and
 * is readable with ordinary SQL. The runner applies every entry whose
 * version is greater than the stored maximum in ONE transaction, so a
 * failed migration leaves the file untouched.
 *
 * No `allowExtension`: we load no native extension, so the capability is
 * never requested.
 */

import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { PATHS } from "../../../config.ts";
import { MIGRATIONS, SCHEMA_VERSION } from "./migrations.ts";

interface LhGlobal {
	__lhWaffleDb?: DatabaseSync;
}

const globalForWaffle = globalThis as typeof globalThis & LhGlobal;

/** The pragmas design §7.1 pins on every open. WAL keeps readers off the
 *  writer's back; NORMAL is the right durability/speed trade for a local
 *  app (a crash can lose the last transaction, never corrupt the file);
 *  the 5 s busy timeout absorbs a second connection (the backup script's
 *  VACUUM INTO) without a SQLITE_BUSY storm; foreign keys are declared on
 *  purpose; a 64 MiB mmap window keeps the working set cheap. */
function applyPragmas(db: DatabaseSync): void {
	db.exec("PRAGMA journal_mode = WAL");
	db.exec("PRAGMA synchronous = NORMAL");
	db.exec("PRAGMA busy_timeout = 5000");
	db.exec("PRAGMA foreign_keys = ON");
	db.exec("PRAGMA mmap_size = 67108864");
}

const SCHEMA_MIGRATIONS_DDL =
	"CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)";

function tableExists(db: DatabaseSync, name: string): boolean {
	return (
		db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
		undefined
	);
}

function storedVersion(db: DatabaseSync): number {
	if (!tableExists(db, "schema_migrations")) return 0;
	const row = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as
		| { version: number | null }
		| undefined;
	return row?.version ?? 0;
}

/**
 * Forward-only, transactional migration. Applies every entry in
 * MIGRATIONS whose version is greater than the stored maximum, records
 * each one, and commits — or rolls the whole batch back and rethrows.
 * Running it twice in a row is a no-op. A database written by a NEWER
 * build refuses loudly and is left exactly as it was.
 */
export function migrate(db: DatabaseSync): void {
	const current = storedVersion(db);
	if (current > SCHEMA_VERSION) {
		throw new Error("waffle schema is newer than this build");
	}
	const pending = MIGRATIONS.filter((migration) => migration.version > current);
	if (pending.length === 0) {
		if (!tableExists(db, "schema_migrations")) db.exec(SCHEMA_MIGRATIONS_DDL);
		return;
	}
	withTx(db, () => {
		db.exec(SCHEMA_MIGRATIONS_DDL);
		const record = db.prepare(
			"INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
		);
		for (const migration of pending) {
			db.exec(migration.sql);
			record.run(migration.version, new Date().toISOString());
		}
	});
}

/**
 * Run `fn` inside one SQLite transaction. Commits on return, rolls back
 * and RETHROWS on throw — errors are never swallowed (a caller that wants
 * to absorb one catches it itself). Synchronous: `fn` must be too.
 */
export function withTx<T>(db: DatabaseSync, fn: () => T): T {
	db.exec("BEGIN");
	try {
		const result = fn();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		try {
			db.exec("ROLLBACK");
		} catch {
			// A rollback failure must not mask the original error.
		}
		throw error;
	}
}

/**
 * The process-wide handle: opens `data/waffle.db` on first use, creates
 * the data subdirectories, applies the pragmas and the migrations. Later
 * calls return the SAME handle (globalThis singleton, see module doc).
 */
export function waffleDb(): DatabaseSync {
	const existing = globalForWaffle.__lhWaffleDb;
	if (existing?.isOpen) return existing;

	// The database file's parent (the data dir) and the three dirs the
	// design expects to exist beside it. mkdir is idempotent.
	fs.mkdirSync(PATHS.data, { recursive: true });
	fs.mkdirSync(PATHS.waffleMedia, { recursive: true });
	fs.mkdirSync(PATHS.waffleBackups, { recursive: true });
	fs.mkdirSync(PATHS.waffleModels, { recursive: true });

	const db = new DatabaseSync(PATHS.waffleDb);
	try {
		applyPragmas(db);
		migrate(db);
	} catch (error) {
		// A failed open/migration must not leak a half-configured handle.
		db.close();
		throw error;
	}
	globalForWaffle.__lhWaffleDb = db;
	return db;
}

/**
 * Tests need every file to start from a fresh database: close and clear
 * the singleton. LH_DATA_DIR is bound at module load, so the PATH stays
 * fixed per process — callers reset the HANDLE, not the location.
 */
export function resetWaffleDbForTest(): void {
	const db = globalForWaffle.__lhWaffleDb;
	globalForWaffle.__lhWaffleDb = undefined;
	if (db?.isOpen) db.close();
}
