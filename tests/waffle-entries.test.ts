/**
 * Segment 05 · task 05.1 — the entries store and idempotency.
 *
 * The data-dir seam (config.ts) is evaluated at MODULE LOAD, so LH_DATA_DIR
 * is set before the first import that binds paths; this file owns its own
 * process. Every test starts from an empty database file.
 *
 * These pin the capture write's promises: one entry row per call, one
 * idempotent result per (device, key), stable cursor pagination, and the
 * soft/hard delete split.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, after, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-entries-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { createEntry, deleteEntry, getEntry, listEntries, updateEntry, WaffleNotFoundError, WaffleValidationError } =
	await import("../src/server/waffle/entries.ts");
const { IdempotencyConflictError, applyIdempotent } = await import(
	"../src/server/waffle/idempotency.ts"
);

const NOW = new Date("2026-11-01T02:00:00.000Z"); // Sun 1 Nov 2026, 10:00 +08

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
}

beforeEach(freshDb);

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function count(
	table: "entries" | "activity" | "client_ops" | "tasks" | "reminders" | "task_completions" | "media",
): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

/** Write one attachment row for an owner plus the bytes it names. */
function attach(ownerType: "entry" | "task", ownerId: string, id: string): string {
	const relative = path.join("2026", "11", `${id}.bin`);
	fs.mkdirSync(path.dirname(path.join(PATHS.waffleMedia, relative)), { recursive: true });
	fs.writeFileSync(path.join(PATHS.waffleMedia, relative), "bytes");
	waffleDb()
		.prepare(
			"INSERT INTO media (id, owner_type, owner_id, kind, path, created_at) VALUES (?, ?, ?, 'file', ?, ?)",
		)
		.run(id, ownerType, ownerId, relative, NOW.toISOString());
	return relative;
}

function create(text: string, key: string, at = NOW, deviceId?: string) {
	return createEntry({ text, idempotencyKey: key, now: at, ...(deviceId === undefined ? {} : { deviceId }) });
}

describe("createEntry", () => {
	it("writes one entry row, one activity row and one applied key", () => {
		const result = create("a quiet note", "key-1");

		assert.equal(result.task, null, "a bare note is not actionable");
		assert.equal(result.entry.kind, "capture");
		assert.equal(result.entry.title, "a quiet note");
		assert.equal(result.entry.body, "");
		assert.equal(result.entry.source, "web");
		assert.equal(result.entry.archivedAt, null);
		assert.equal(result.entry.pinned, false);
		assert.deepEqual(result.entry.meta, {
			parsed: result.parsed,
			deviceId: null,
		});

		assert.equal(count("entries"), 1);
		assert.equal(count("activity"), 1);
		assert.equal(count("client_ops"), 1);
		assert.deepEqual(getEntry(result.entry.id), result.entry);
	});

	it("keeps the parser snapshot: title minus tokens, due date in UTC", () => {
		const result = create("call the dentist tomorrow", "key-2");
		assert.equal(result.entry.title, "call the dentist");
		assert.equal(result.parsed.dueAt, "2026-11-01T16:00:00.000Z", "tomorrow 00:00 +08");
		assert.equal(result.entry.meta.parsed !== undefined, true);
	});

	it("returns the identical result for a replay and writes nothing twice", () => {
		const first = create("call the dentist tomorrow", "same-key");
		const second = create("call the dentist tomorrow", "same-key");

		assert.deepEqual(second, first, "the replay returns the first result byte-for-byte");
		assert.equal(count("entries"), 1);
		assert.equal(count("activity"), 1);
		assert.equal(count("client_ops"), 1);
	});

	it("scopes keys per device: the same key on another device writes again", () => {
		const a = create("note from the laptop", "shared-key", NOW, "device-a");
		const b = create("note from the phone", "shared-key", NOW, "device-b");

		assert.notEqual(a.entry.id, b.entry.id);
		assert.equal(count("entries"), 2);
	});

	it("410-style conflict: the same key with a different payload is refused", () => {
		create("buy milk", "conflict-key", NOW, "device-a");
		assert.throws(
			() => create("buy bread", "conflict-key", NOW, "device-a"),
			IdempotencyConflictError,
		);
		assert.equal(count("entries"), 1, "the refused call wrote nothing");
	});

});

describe("applyIdempotent", () => {
	it("runs fn once and returns the stored JSON result on replay", () => {
		let runs = 0;
		const first = applyIdempotent("op-1", "device-a", () => {
			runs += 1;
			return { n: runs, nested: { ok: true } };
		});
		const second = applyIdempotent("op-1", "device-a", () => {
			runs += 1;
			return { n: runs, nested: { ok: false } };
		});

		assert.equal(runs, 1);
		assert.deepEqual(first, { n: 1, nested: { ok: true } });
		assert.deepEqual(second, first);
	});

	it("does not store the key when fn throws", () => {
		assert.throws(
			() =>
				applyIdempotent("op-boom", null, () => {
					throw new Error("boom");
				}),
			/boom/,
		);
		assert.equal(count("client_ops"), 0);
		// A later retry with the same key is free to succeed.
		const value = applyIdempotent("op-boom", null, () => 42);
		assert.equal(value, 42);
	});
});

describe("listEntries", () => {
	it("orders created_at DESC, id DESC and walks a stable cursor", () => {
		const ids: string[] = [];
		for (let i = 0; i < 5; i++) {
			const at = new Date(NOW.getTime() + i * 1000);
			ids.push(create(`note ${i}`, `page-${i}`, at).entry.id);
		}
		const expected = [...ids].reverse();

		const first = listEntries({ limit: 2 });
		assert.equal(first.entries.length, 2);
		assert.deepEqual(
			first.entries.map((entry) => entry.id),
			expected.slice(0, 2),
		);
		assert.ok(first.next !== null);

		const second = listEntries({ cursor: first.next ?? "", limit: 2 });
		assert.deepEqual(
			second.entries.map((entry) => entry.id),
			expected.slice(2, 4),
		);
		assert.ok(second.next !== null);

		const third = listEntries({ cursor: second.next ?? "", limit: 2 });
		assert.deepEqual(
			third.entries.map((entry) => entry.id),
			expected.slice(4),
		);
		assert.equal(third.next, null);
	});

	it("filters by kind and collection id", () => {
		create("a note", "kind-1");
		create("a capture tomorrow", "kind-2");

		assert.equal(listEntries({ kind: "capture" }).entries.length, 2);
		assert.equal(listEntries({ kind: "note" }).entries.length, 0);
		assert.equal(listEntries({ collectionId: "missing" }).entries.length, 0);
	});

	it("rejects a cursor that is not ours", () => {
		assert.throws(() => listEntries({ cursor: "not-a-cursor" }), WaffleValidationError);
	});
});

describe("updateEntry", () => {
	it("patches the editable words and stamps updated_at", () => {
		const created = create("old words", "update-1");
		const updated = updateEntry(created.entry.id, {
			title: "new words",
			body: "a body",
			why: "because",
		});

		assert.equal(updated.title, "new words");
		assert.equal(updated.body, "a body");
		assert.equal(updated.why, "because");
		assert.equal(updated.createdAt, created.entry.createdAt);
		assert.notEqual(updated.updatedAt, created.entry.updatedAt);
		assert.deepEqual(getEntry(created.entry.id), updated);
		assert.equal(count("activity"), 2, "the update is an activity too");
	});

	it("404s an unknown id and refuses an empty title", () => {
		assert.throws(() => updateEntry("missing", { title: "x" }), WaffleNotFoundError);

		const created = create("keep me", "update-2");
		assert.throws(() => updateEntry(created.entry.id, { title: "  " }), WaffleValidationError);
		assert.equal(getEntry(created.entry.id)?.title, "keep me");
	});

	it("is a no-op for an empty patch", () => {
		const created = create("unchanged", "update-3");
		const updated = updateEntry(created.entry.id, {});
		assert.deepEqual(updated, created.entry);
		assert.equal(count("activity"), 1);
	});
});

describe("deleteEntry", () => {
	it("soft deletes by stamping archived_at, and lists can filter it", () => {
		const created = create("archive me", "delete-1");
		deleteEntry(created.entry.id);

		const archived = getEntry(created.entry.id);
		assert.ok(archived);
		assert.notEqual(archived.archivedAt, null);
		assert.equal(listEntries({}).entries.length, 1, "lists include archived rows by default");
		assert.equal(listEntries({ includeArchived: false }).entries.length, 0);
	});

	it("hard deletes the row", () => {
		const created = create("remove me", "delete-2");
		deleteEntry(created.entry.id, { hard: true });

		assert.equal(getEntry(created.entry.id), null);
		assert.equal(count("entries"), 0);
		assert.equal(count("activity"), 2, "created + deleted");
	});

	it("hard delete removes the linked task's reminders, completions and attachments", () => {
		const created = create("call the dentist tomorrow", "delete-deps-1");
		assert.ok(created.task, "a temporal capture creates the linked task");
		const at = NOW.toISOString();
		waffleDb()
			.prepare(
				"INSERT INTO reminders (id, task_id, kind, created_at, updated_at) VALUES (?, ?, 'absolute', ?, ?)",
			)
			.run("rem-1", created.task.id, at, at);
		waffleDb()
			.prepare("INSERT INTO task_completions (id, task_id, completed_at) VALUES (?, ?, ?)")
			.run("done-1", created.task.id, at);
		const entryMedia = attach("entry", created.entry.id, "media-entry");
		const taskMedia = attach("task", created.task.id, "media-task");

		deleteEntry(created.entry.id, { hard: true });

		assert.equal(count("tasks"), 0);
		assert.equal(count("reminders"), 0);
		assert.equal(count("task_completions"), 0);
		assert.equal(count("media"), 0);
		assert.equal(fs.existsSync(path.join(PATHS.waffleMedia, entryMedia)), false);
		assert.equal(fs.existsSync(path.join(PATHS.waffleMedia, taskMedia)), false);
	});

	it("soft delete leaves the linked task, its dependents and attachments intact", () => {
		const created = create("call the dentist tomorrow", "delete-deps-2");
		assert.ok(created.task, "a temporal capture creates the linked task");
		const at = NOW.toISOString();
		waffleDb()
			.prepare(
				"INSERT INTO reminders (id, task_id, kind, created_at, updated_at) VALUES (?, ?, 'absolute', ?, ?)",
			)
			.run("rem-2", created.task.id, at, at);
		waffleDb()
			.prepare("INSERT INTO task_completions (id, task_id, completed_at) VALUES (?, ?, ?)")
			.run("done-2", created.task.id, at);
		const relative = attach("entry", created.entry.id, "media-soft");

		deleteEntry(created.entry.id);

		assert.equal(count("tasks"), 1);
		assert.equal(count("reminders"), 1);
		assert.equal(count("task_completions"), 1);
		assert.equal(count("media"), 1);
		assert.equal(fs.existsSync(path.join(PATHS.waffleMedia, relative)), true);
	});

	it("404s an unknown id", () => {
		assert.throws(() => deleteEntry("missing"), WaffleNotFoundError);
	});
});
