/**
 * Segment 02 · task 02.3 — backup and prune.
 *
 * Everything here is hermetic: the data dir is a fresh mkdtemp, the database
 * is a real `node:sqlite` file seeded with one row, and no path is taken from
 * config.ts (runBackup takes `dataDir` explicitly, which is what the host
 * script at segment 17 uses).
 *
 * What the test pins, in the design's words (§7.1):
 * - the DB snapshot is `VACUUM INTO` — a consistent file that opens and
 *   passes `PRAGMA integrity_check`, not a byte copy of a WAL);
 * - JSONL stores are copied LINE-VALIDATED — a trailing partial object is
 *   dropped, never repaired;
 * - media is a hardlink mirror (same inode, no second copy of the bytes);
 * - materials/, jobs/ and prompts/ are REAL copies: a rewrite after the
 *   backup must not reach the snapshot;
 * - auth.json, remote-access.json (host-only pairing token), models/ and
 *   debug/ are excluded on purpose;
 * - retention is 14 daily + 6 monthly, deterministic given `now`.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { pruneBackups, runBackup } from "../src/server/waffle/backup.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-backup-data-"));
const PRUNE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-backup-prune-"));

/** Wednesday 2026-11-04 03:00 in the host's local zone (Asia/Kuala_Lumpur). */
const NOW = new Date("2026-11-04T03:00:00+08:00");

const write = (rel: string, contents: string | Uint8Array): string => {
	const abs = path.join(DATA_DIR, rel);
	fs.mkdirSync(path.dirname(abs), { recursive: true });
	fs.writeFileSync(abs, contents);
	return abs;
};

before(() => {
	// A real database with one row, so the snapshot is provably queryable.
	const db = new DatabaseSync(path.join(DATA_DIR, "waffle.db"));
	db.exec("CREATE TABLE entries (id TEXT PRIMARY KEY, title TEXT NOT NULL)");
	db.prepare("INSERT INTO entries (id, title) VALUES (?, ?)").run("e1", "kept across the backup");
	db.close();

	// JSONL with a valid complete line, a valid second line, and a trailing
	// object truncated mid-key (the crash signature the design calls out).
	write("graph/nodes.jsonl", '{"id":"n1","title":"one"}\n{"id":"n2","title":"two"}\n{"id":"n3","ti');
	write("graph/sources.json", '{"src1":{"name":"notes"}}\n');
	write("chats/chat-1.json", '{"id":"chat-1","messages":[]}\n');
	write("settings.json", '{"version":1,"general":{"autoUpdate":true}}\n');
	write("remote-access.json", '{"token":"redacted"}\n');
	// User content that must survive a restore: a course upload (original +
	// parsed text + segments), a background job record, a prompt override.
	write("materials/mat_1/lecture.pdf", new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]));
	write("materials/mat_1/text.md", "# Lecture\n\nThe extracted text.\n");
	write("materials/mat_1/segments.json", '{"version":1,"segments":[]}\n');
	write("jobs/job_1.json", '{"id":"job_1","status":"succeeded"}\n');
	write("prompts/system-prompt.md", "You are a careful tutor.\n");
	write("media/2026/11/photo.jpg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
	// Explicit exclusions: neither may ever appear in a backup tree.
	write("auth.json", '{"OPENAI_API_KEY":"must-not-be-backed-up"}\n');
	write("models/x.bin", new Uint8Array([1, 2, 3]));
	write("debug/events.jsonl", '{"secret":"debug"}\n');
});

after(() => {
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
	fs.rmSync(PRUNE_DIR, { recursive: true, force: true });
});

describe("runBackup()", () => {
	it("writes one dated directory with a consistent database snapshot", () => {
		const result = runBackup({ now: NOW, dataDir: DATA_DIR });

		assert.equal(result.dir, path.join(DATA_DIR, "backups", "2026-11-04"));
		assert.ok(fs.statSync(result.dir).isDirectory());
		assert.ok(result.dbBytes > 0, "the snapshot has bytes");

		const snapshot = path.join(result.dir, "waffle.db");
		assert.equal(fs.statSync(snapshot).size, result.dbBytes);

		const db = new DatabaseSync(snapshot);
		try {
			const check = db.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
			assert.equal(check.integrity_check, "ok");
			const row = db.prepare("SELECT title FROM entries WHERE id = ?").get("e1") as
				| { title: string }
				| undefined;
			assert.equal(row?.title, "kept across the backup");
		} finally {
			db.close();
		}

		assert.ok(result.files.includes("waffle.db"));
		assert.ok(result.files.includes("settings.json"));
		assert.equal(
			result.files.includes("remote-access.json"),
			false,
			"the pairing token never rides in a backup",
		);
		assert.ok(result.files.includes("graph/sources.json"));
		assert.ok(result.files.includes("chats/chat-1.json"));
		assert.ok(result.files.includes("materials/mat_1/lecture.pdf"));
		assert.ok(result.files.includes("materials/mat_1/text.md"));
		assert.ok(result.files.includes("materials/mat_1/segments.json"));
		assert.ok(result.files.includes("jobs/job_1.json"));
		assert.ok(result.files.includes("prompts/system-prompt.md"));
		assert.ok(result.files.includes("media/2026/11/photo.jpg"));
	});

	it("copies materials, jobs and prompts byte-for-byte", () => {
		const result = runBackup({ now: NOW, dataDir: DATA_DIR });

		for (const rel of [
			"materials/mat_1/lecture.pdf",
			"materials/mat_1/text.md",
			"materials/mat_1/segments.json",
			"jobs/job_1.json",
			"prompts/system-prompt.md",
		]) {
			assert.deepEqual(
				fs.readFileSync(path.join(result.dir, rel)),
				fs.readFileSync(path.join(DATA_DIR, rel)),
				`${rel} is identical in the snapshot`,
			);
		}
	});

	it("real-copies materials: mutating text.md after the backup leaves the snapshot alone", () => {
		const result = runBackup({ now: NOW, dataDir: DATA_DIR });
		const snapshotText = path.join(result.dir, "materials", "mat_1", "text.md");
		const original = fs.readFileSync(snapshotText, "utf8");
		const source = path.join(DATA_DIR, "materials", "mat_1", "text.md");
		const sourceBefore = fs.readFileSync(source, "utf8");

		try {
			fs.writeFileSync(source, "# Re-parsed\n\nRewritten after the backup.\n", "utf8");
			assert.equal(
				fs.readFileSync(snapshotText, "utf8"),
				original,
				"the snapshot is a real copy, not a hardlink",
			);
		} finally {
			fs.writeFileSync(source, sourceBefore, "utf8");
		}
	});

	it("drops a trailing partial JSONL line and keeps every complete one", () => {
		const result = runBackup({ now: NOW, dataDir: DATA_DIR });
		const copied = fs.readFileSync(path.join(result.dir, "graph", "nodes.jsonl"), "utf8");
		const lines = copied.split("\n").filter(Boolean);

		assert.deepEqual(lines, ['{"id":"n1","title":"one"}', '{"id":"n2","title":"two"}']);
		assert.ok(!copied.includes('"n3"'), "the truncated object is absent");
	});

	it("mirrors media as hardlinks (same inode), falling back only on EXDEV", () => {
		const result = runBackup({ now: NOW, dataDir: DATA_DIR });
		const source = fs.statSync(path.join(DATA_DIR, "media", "2026", "11", "photo.jpg"));
		const mirror = fs.statSync(path.join(result.dir, "media", "2026", "11", "photo.jpg"));

		assert.equal(mirror.ino, source.ino, "same inode: the bytes are not copied twice");
		assert.ok(mirror.nlink >= 2);
	});

	it("never copies auth.json, remote-access.json, models/ or debug/", () => {
		const result = runBackup({ now: NOW, dataDir: DATA_DIR });
		assert.equal(fs.existsSync(path.join(result.dir, "auth.json")), false);
		assert.equal(fs.existsSync(path.join(result.dir, "remote-access.json")), false);
		assert.equal(fs.existsSync(path.join(result.dir, "models")), false);
		assert.equal(fs.existsSync(path.join(result.dir, "debug")), false);
		assert.equal(fs.existsSync(path.join(result.dir, "backups")), false);
		assert.ok(!result.files.some((file) => file.startsWith("models/")));
		assert.ok(!result.files.includes("remote-access.json"));
	});

	it("honours an explicit backupDir", () => {
		const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-backup-elsewhere-"));
		try {
			const result = runBackup({ now: NOW, dataDir: DATA_DIR, backupDir: elsewhere });
			assert.equal(result.dir, path.join(elsewhere, "2026-11-04"));
			assert.ok(fs.existsSync(path.join(result.dir, "waffle.db")));
		} finally {
			fs.rmSync(elsewhere, { recursive: true, force: true });
		}
	});
});

describe("pruneBackups()", () => {
	/** Create empty date-named backup directories. */
	const seed = (names: string[]): void => {
		fs.rmSync(PRUNE_DIR, { recursive: true, force: true });
		fs.mkdirSync(PRUNE_DIR, { recursive: true });
		for (const name of names) fs.mkdirSync(path.join(PRUNE_DIR, name), { recursive: true });
	};
	const remaining = (): string[] =>
		fs
			.readdirSync(PRUNE_DIR)
			.filter((name) => fs.statSync(path.join(PRUNE_DIR, name)).isDirectory())
			.sort();

	it("keeps the newest 14 daily snapshots", () => {
		const names = Array.from({ length: 20 }, (_, i) => {
			const day = String(i + 1).padStart(2, "0");
			return `2026-09-${day}`;
		});
		seed(names);
		const removed = pruneBackups(PRUNE_DIR, new Date("2026-11-04T03:00:00+08:00"));
		const kept = remaining();

		assert.equal(kept.length, 14);
		assert.equal(kept[0], "2026-09-07");
		assert.equal(kept.at(-1), "2026-09-20");
		assert.equal(removed.length, 6);
		assert.deepEqual(remaining().filter((name) => name < "2026-09-07"), []);
	});

	it("keeps the newest snapshot of each of the newest 6 months on top of the daily 14", () => {
		const names: string[] = [];
		// Fourteen daily snapshots in November, then the first of each earlier
		// month. The newest six MONTHS are Nov–Jun; November's newest is
		// already one of the daily 14, so five extra month-first dirs stay.
		for (let day = 1; day <= 14; day += 1) {
			names.push(`2026-11-${String(day).padStart(2, "0")}`);
		}
		for (const month of ["04", "05", "06", "07", "08", "09", "10"]) {
			names.push(`2026-${month}-01`);
		}
		seed(names);
		const removed = pruneBackups(
			PRUNE_DIR,
			new Date("2026-11-20T03:00:00+08:00"),
			14,
			6,
		);
		const kept = remaining();

		assert.equal(kept.length, 19);
		assert.ok(kept.includes("2026-11-14"), "the newest daily survives");
		for (const month of ["06", "07", "08", "09", "10"]) {
			assert.ok(kept.includes(`2026-${month}-01`), `monthly ${month} survives`);
		}
		assert.equal(kept.includes("2026-05-01"), false, "the 7th month is dropped");
		assert.equal(kept.includes("2026-04-01"), false);
		assert.equal(removed.length, 2);
	});

	it("is deterministic and idempotent: a second prune removes nothing", () => {
		seed(["2026-11-01", "2026-11-02", "2026-11-03"]);
		const now = new Date("2026-11-04T03:00:00+08:00");
		assert.deepEqual(pruneBackups(PRUNE_DIR, now, 2, 1), [path.join(PRUNE_DIR, "2026-11-01")]);
		assert.deepEqual(pruneBackups(PRUNE_DIR, now, 2, 1), []);
	});

	it("ignores directories whose date is in the future and non-date entries", () => {
		seed(["2026-11-01", "2026-11-02", "2027-01-01"]);
		fs.writeFileSync(path.join(PRUNE_DIR, "notes.txt"), "not a backup");
		const removed = pruneBackups(PRUNE_DIR, new Date("2026-11-04T03:00:00+08:00"), 1, 1);
		assert.deepEqual(removed, [path.join(PRUNE_DIR, "2026-11-01")]);
		assert.ok(fs.existsSync(path.join(PRUNE_DIR, "2027-01-01")), "future dir left alone");
		assert.ok(fs.existsSync(path.join(PRUNE_DIR, "notes.txt")), "non-date entry left alone");
	});

	it("does not fail when the backup directory does not exist yet", () => {
		const missing = path.join(PRUNE_DIR, "never-created");
		assert.deepEqual(pruneBackups(missing, new Date("2026-11-04T03:00:00+08:00")), []);
	});
});
