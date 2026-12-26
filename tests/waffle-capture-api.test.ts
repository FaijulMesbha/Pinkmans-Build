/**
 * Segment 05 · task 05.2 — a capture creates the linked task.
 *
 * One capture is one transaction and at most two rows: the log entry always,
 * the task only when the text (or the chip) is actionable (design §8.1
 * step 4). The parser is segment 03's; these tests prove the store wires its
 * output into `tasks`/`task_tags` exactly, and that undo removes both rows.
 *
 * Hermetic like every waffle test: LH_DATA_DIR before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, after, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-capture-api-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS } = await import("../config.ts");
const { newId } = await import("../src/core/waffle/ids.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { createEntry, deleteEntry, getEntry } = await import("../src/server/waffle/entries.ts");

/** Sun 1 Nov 2026, 10:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T02:00:00.000Z");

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

function create(text: string, key: string, chip?: Parameters<typeof createEntry>[0]["chip"]) {
	return createEntry({ text, idempotencyKey: key, now: NOW, chip: chip ?? null });
}

function count(table: "entries" | "tasks" | "task_tags" | "activity"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

describe("an actionable capture", () => {
	it("creates one entry AND one linked task, due 17:00 local = 09:00 UTC", () => {
		const result = create("call the dentist tomorrow 5pm", "capture-1");

		assert.equal(result.entry.kind, "capture");
		assert.equal(result.entry.title, "call the dentist", "the title holds the words minus tokens");
		assert.ok(result.task, "an actionable capture has a task");
		assert.equal(result.task.entryId, result.entry.id);
		assert.equal(result.task.title, "call the dentist");
		assert.equal(result.task.dueAt, "2026-11-02T09:00:00.000Z", "17:00 +08 is 09:00 UTC");
		assert.equal(result.task.dueHasTime, true);
		assert.equal(result.task.dueTimezone, "Asia/Kuala_Lumpur");
		assert.equal(result.task.priority, 4);
		assert.equal(result.task.projectId, null);
		assert.equal(result.task.recurrenceRule, null);
		assert.equal(result.task.completedAt, null);
		assert.notEqual(result.task.orderKey, "");

		assert.equal(count("entries"), 1);
		assert.equal(count("tasks"), 1);
		assert.equal(count("activity"), 1, "entry + task is ONE mutation, one activity row");
	});

	it("returns the task on the idempotent replay without writing a second one", () => {
		const first = create("call the dentist tomorrow 5pm", "capture-replay");
		const again = create("call the dentist tomorrow 5pm", "capture-replay");

		assert.deepEqual(again, first);
		assert.equal(count("entries"), 1);
		assert.equal(count("tasks"), 1);
	});

	it("links the parser's project and labels from the store vocabularies", () => {
		const projectId = newId(NOW.getTime());
		const labelId = newId(NOW.getTime() + 1);
		waffleDb()
			.prepare("INSERT INTO projects (id, kind, name, created_at) VALUES (?, 'project', ?, ?)")
			.run(projectId, "Home", NOW.toISOString());
		waffleDb()
			.prepare("INSERT INTO tags (id, name) VALUES (?, ?)")
			.run(labelId, "errand");

		const result = create("buy milk #Home @errand tomorrow", "capture-2");
		assert.ok(result.task);
		assert.equal(result.task.projectId, projectId);
		assert.equal(result.entry.title, "buy milk");
		const tags = waffleDb()
			.prepare("SELECT tag_id FROM task_tags WHERE task_id = ?")
			.all(result.task.id) as unknown as { tag_id: string }[];
		assert.deepEqual(
			tags.map((row) => row.tag_id),
			[labelId],
		);
	});

	it("stores a recurrence on the task, never a reminder", () => {
		const result = create("water the plants every monday", "capture-3");
		assert.ok(result.task);
		assert.notEqual(result.task.recurrenceRule, null);
		assert.equal(result.task.recurrenceMode, "fixed");
		const reminders = waffleDb()
			.prepare("SELECT COUNT(*) AS n FROM reminders")
			.get() as { n: number };
		assert.equal(reminders.n, 0, "segment 09/11 own automatic reminders");
		assert.equal(result.parsed.reminderOffsetMin, null);
	});
});

describe("a non-actionable capture", () => {
	it("creates no task for a preference", () => {
		const result = create("i like the pasta", "capture-4");
		assert.equal(result.entry.kind, "preference");
		assert.equal(result.task, null);
		assert.equal(count("entries"), 1);
		assert.equal(count("tasks"), 0);
	});

	it("creates no task for a plain note", () => {
		const result = create("the sky was orange", "capture-5");
		assert.equal(result.entry.kind, "capture");
		assert.equal(result.task, null);
		assert.equal(count("tasks"), 0);
	});
});

describe("Bangla titles", () => {
	it("round-trips byte-identically", () => {
		const text = "আজকের কাজ";
		const result = create(text, "capture-bangla");
		assert.equal(result.entry.title, text);
		assert.deepEqual(Buffer.from(result.entry.title, "utf8"), Buffer.from(text, "utf8"));
		assert.equal(result.task, null, "a bare Bangla title is not actionable");
	});

	it("keeps the Bangla words when a date token is stripped", () => {
		const result = create("আজকের কাজ tomorrow", "capture-bangla-2");
		assert.equal(result.entry.title, "আজকের কাজ");
		assert.ok(result.task, "the date makes it actionable");
		assert.equal(result.task.title, "আজকের কাজ");
	});
});

describe("undo", () => {
	it("hard delete removes the entry AND its task", () => {
		const result = create("call the dentist tomorrow 5pm", "capture-undo");
		assert.ok(result.task);

		deleteEntry(result.entry.id, { hard: true });

		assert.equal(getEntry(result.entry.id), null);
		assert.equal(count("entries"), 0);
		assert.equal(count("tasks"), 0);
		assert.equal(count("task_tags"), 0);
	});

	it("soft delete archives the entry and its task together", () => {
		const result = create("call the dentist tomorrow 5pm", "capture-archive");
		assert.ok(result.task);

		deleteEntry(result.entry.id);

		assert.notEqual(getEntry(result.entry.id)?.archivedAt, null);
		const task = waffleDb()
			.prepare("SELECT archived_at FROM tasks WHERE id = ?")
			.get(result.task.id) as { archived_at: string | null } | undefined;
		assert.notEqual(task?.archived_at, null);
	});
});
