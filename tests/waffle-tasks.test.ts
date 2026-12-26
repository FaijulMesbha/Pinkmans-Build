/**
 * Segment 09 · task 09.2 — tasks CRUD, ordering and bulk.
 *
 * The plan's Step 1 list, pinned through the store: one-level subtasks are
 * enforced, `orderKey` stays strictly ordered under 50 inserts, a move
 * between sections rewrites `order_key`, a bulk reschedule sets one local
 * date for every id in one transaction with one activity row and one
 * `waffle-changed`, and a task read carries its labels and reminders.
 *
 * Hermetic: LH_DATA_DIR before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-tasks-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { WaffleNotFoundError, WaffleValidationError } = await import(
	"../src/server/waffle/entries.ts"
);
const { subscribe } = await import("../src/core/events.ts");
const { searchKeyword } = await import("../src/server/waffle/search-index.ts");
const { createProject, createSection } = await import("../src/server/waffle/projects.ts");
const { createLabel } = await import("../src/server/waffle/labels.ts");
const tasks = await import("../src/server/waffle/tasks.ts");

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

function count(table: "tasks" | "task_tags" | "task_completions" | "activity"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

function listen(): { events: ServerEvent[]; off: () => void } {
	const events: ServerEvent[] = [];
	const off = subscribe((event) => events.push(event));
	return { events, off };
}

describe("createTask", () => {
	it("defaults priority 4, no due time, no entry link, and reads its labels and reminders", () => {
		const label = createLabel({ name: "Essay" });
		const activityBefore = count("activity");
		const task = tasks.createTask({ title: "  Write the essay  ", labelIds: [label.id] });

		assert.equal(task.title, "Write the essay", "the title is trimmed");
		assert.equal(task.priority, 4);
		assert.equal(task.notes, "");
		assert.equal(task.dueAt, null);
		assert.equal(task.dueHasTime, false);
		assert.equal(task.dueTimezone, null);
		assert.equal(task.entryId, null, "entry_id is set by capture, never by this store");
		assert.equal(task.parentId, null);
		assert.ok(task.orderKey.length > 0);
		assert.deepEqual(task.labelIds, [label.id]);
		assert.deepEqual(task.reminders, [], "a task read always carries the reminders field");
		assert.equal(count("activity"), activityBefore + 1, "one activity row per mutation");
	});

	it("rejects an empty title and a bad priority", () => {
		assert.throws(() => tasks.createTask({ title: "   " }), WaffleValidationError);
		assert.throws(
			() => tasks.createTask({ title: "x", priority: 5 as unknown as 4 }),
			WaffleValidationError,
		);
	});

	it("is idempotent on the key: one row, one response", () => {
		const first = tasks.createTask({ title: "One", idempotencyKey: "k1" });
		const second = tasks.createTask({ title: "One", idempotencyKey: "k1" });
		assert.deepEqual(second, first);
		assert.equal(count("tasks"), 1);
	});
});

describe("one-level subtasks", () => {
	it("a child may not have a child, and inherits its parent's project", () => {
		const project = createProject({ name: "Thesis" });
		const parent = tasks.createTask({ title: "Draft", projectId: project.id });
		const child = tasks.createTask({ title: "Intro", parentId: parent.id });

		assert.equal(child.parentId, parent.id);
		assert.equal(child.projectId, project.id, "the subtask inherits the project");
		assert.throws(
			() => tasks.createTask({ title: "Ref", parentId: child.id }),
			WaffleValidationError,
		);
		assert.throws(() => tasks.createTask({ title: "Ref", parentId: "missing" }), WaffleNotFoundError);
	});
});

describe("ordering", () => {
	it("keeps strictly increasing order keys under 50 inserts", () => {
		const project = createProject({ name: "List" });
		for (let i = 0; i < 50; i++) tasks.createTask({ title: `task ${i}`, projectId: project.id });

		const listed = tasks.listTasks({ projectId: project.id }).tasks;
		assert.equal(listed.length, 50);
		assert.deepEqual(
			listed.map((task) => task.title),
			Array.from({ length: 50 }, (_, i) => `task ${i}`),
			"manual order is creation order",
		);
		for (let i = 1; i < listed.length; i++) {
			assert.ok(
				(listed[i - 1]?.orderKey ?? "") < (listed[i]?.orderKey ?? ""),
				`key ${i} must sort after ${i - 1}`,
			);
		}
	});

	it("rewrites order_key when a task moves between sections", () => {
		const project = createProject({ name: "Board" });
		const todo = createSection({ projectId: project.id, name: "Todo" });
		const doing = createSection({ projectId: project.id, name: "Doing" });
		const task = tasks.createTask({ title: "Card", projectId: project.id, sectionId: todo.id });

		const moved = tasks.moveTask(task.id, { sectionId: doing.id });
		assert.equal(moved.sectionId, doing.id);
		assert.equal(moved.projectId, project.id);
		assert.notEqual(moved.orderKey, task.orderKey);
		assert.deepEqual(
			tasks.listTasks({ sectionId: doing.id }).tasks.map((row) => row.id),
			[task.id],
		);
	});

	it("drops a stale section when the task changes project", () => {
		const from = createProject({ name: "From" });
		const to = createProject({ name: "To" });
		const column = createSection({ projectId: from.id, name: "Doing" });
		const task = tasks.createTask({ title: "Card", projectId: from.id, sectionId: column.id });

		const moved = tasks.moveTask(task.id, { projectId: to.id });
		assert.equal(moved.projectId, to.id);
		assert.equal(moved.sectionId, null, "a column of the old project cannot follow");

		const patched = tasks.updateTask(task.id, { projectId: from.id });
		assert.equal(patched.projectId, from.id);
		assert.equal(patched.sectionId, null);
	});

	it("moves before another task (and to the end with beforeId null)", () => {
		const project = createProject({ name: "Order" });
		const a = tasks.createTask({ title: "A", projectId: project.id });
		tasks.createTask({ title: "B", projectId: project.id });
		const c = tasks.createTask({ title: "C", projectId: project.id });

		tasks.moveTask(c.id, { beforeId: a.id });
		assert.deepEqual(
			tasks.listTasks({ projectId: project.id }).tasks.map((task) => task.title),
			["C", "A", "B"],
		);

		tasks.moveTask(c.id, { beforeId: null });
		assert.deepEqual(
			tasks.listTasks({ projectId: project.id }).tasks.map((task) => task.title),
			["A", "B", "C"],
		);
	});
});

describe("due time and timezone", () => {
	it("carries the zone with the time and clears it for an all-day date", () => {
		const timed = tasks.createTask({
			title: "Timed",
			dueAt: "2026-11-05T09:00:00.000Z",
			dueHasTime: true,
		});
		assert.equal(timed.dueHasTime, true);
		assert.equal(timed.dueTimezone, "Asia/Kuala_Lumpur");

		const allDay = tasks.createTask({ title: "All day", dueAt: "2026-11-05" });
		assert.equal(allDay.dueAt, "2026-11-04T16:00:00.000Z", "local midnight in Asia/KL");
		assert.equal(allDay.dueHasTime, false);
		assert.equal(allDay.dueTimezone, null);

		assert.throws(
			() => tasks.createTask({ title: "Bad", dueHasTime: true }),
			WaffleValidationError,
			"a time without a date is not a due",
		);
	});

	it("clearing dueAt clears the time and the zone together", () => {
		const task = tasks.createTask({
			title: "Clear me",
			dueAt: "2026-11-05T09:00:00.000Z",
			dueHasTime: true,
		});
		const cleared = tasks.updateTask(task.id, { dueAt: null });
		assert.equal(cleared.dueAt, null);
		assert.equal(cleared.dueHasTime, false);
		assert.equal(cleared.dueTimezone, null);
	});

	it("validates deadline and duration", () => {
		assert.throws(
			() => tasks.createTask({ title: "x", deadlineAt: "not-a-date" }),
			WaffleValidationError,
		);
		assert.throws(
			() => tasks.createTask({ title: "x", deadlineAt: "2026-11-05T09:00:00.000Z", durationMin: 0 }),
			WaffleValidationError,
		);
	});
});

describe("updateTask", () => {
	it("patches fields, replaces labels, re-indexes and emits once", () => {
		const label = createLabel({ name: "Reading" });
		const task = tasks.createTask({ title: "Read chapter", labelIds: [label.id] });
		assert.equal(searchKeyword("chapter").length, 1);

		const { events, off } = listen();
		try {
			const updated = tasks.updateTask(task.id, {
				title: "Read appendix",
				notes: "the xylophone appendix",
				priority: 1,
				labelIds: [],
			});
			assert.equal(updated.title, "Read appendix");
			assert.equal(updated.priority, 1);
			assert.deepEqual(updated.labelIds, []);
			assert.equal(count("task_tags"), 0);
			assert.equal(searchKeyword("chapter").length, 0);
			const hits = searchKeyword("xylophone");
			assert.equal(hits[0]?.ownerId, task.id, "the notes are re-indexed");
			assert.equal(events.length, 1, "one waffle-changed for one mutation");
		} finally {
			off();
		}
	});

	it("404s on an unknown id", () => {
		assert.throws(() => tasks.updateTask("missing", { title: "x" }), WaffleNotFoundError);
		assert.equal(tasks.getTask("missing"), null);
	});

	it("rejects a bad recurrence rule and keeps mode in step with it", () => {
		assert.throws(
			() => tasks.createTask({ title: "x", recurrenceRule: "every nonsense" }),
			WaffleValidationError,
		);
		const task = tasks.createTask({ title: "Yoga", recurrenceRule: "FREQ=WEEKLY;BYDAY=MO" });
		assert.equal(task.recurrenceMode, "fixed");
		assert.notEqual(task.recurrenceDtstart, null, "a rule always has a dtstart anchor");
		const cleared = tasks.updateTask(task.id, { recurrenceRule: null });
		assert.equal(cleared.recurrenceRule, null);
		assert.equal(cleared.recurrenceMode, null);
	});
});

describe("deleteTask", () => {
	it("archives softly by default and keeps the row readable", () => {
		const project = createProject({ name: "Soft" });
		const task = tasks.createTask({ title: "Archive me", projectId: project.id });
		tasks.deleteTask(task.id);

		assert.notEqual(tasks.getTask(task.id)?.archivedAt ?? null, null);
		assert.deepEqual(tasks.listTasks({ projectId: project.id }).tasks, []);
		assert.equal(count("tasks"), 1, "soft delete never removes the row");
	});

	it("hard deletes the task, its labels, its subtasks and its index row", () => {
		const label = createLabel({ name: "Temp" });
		const parent = tasks.createTask({ title: "Parent", labelIds: [label.id] });
		tasks.createTask({ title: "Child", parentId: parent.id });
		assert.equal(count("task_tags"), 1);

		tasks.deleteTask(parent.id, { hard: true });
		assert.equal(count("tasks"), 0);
		assert.equal(count("task_tags"), 0);
		assert.deepEqual(searchKeyword("Parent"), []);
	});
});

describe("listTasks", () => {
	it("filters by project, label, text and cursor", () => {
		const project = createProject({ name: "Filter" });
		const label = createLabel({ name: "Urgent" });
		tasks.createTask({ title: "Alpha", projectId: project.id, labelIds: [label.id] });
		tasks.createTask({ title: "Beta", projectId: project.id });
		tasks.createTask({ title: "Gamma" });

		assert.equal(tasks.listTasks({ projectId: project.id }).tasks.length, 2);
		assert.deepEqual(
			tasks.listTasks({ labelId: label.id }).tasks.map((task) => task.title),
			["Alpha"],
		);
		assert.deepEqual(
			tasks.listTasks({ q: "amm" }).tasks.map((task) => task.title),
			["Gamma"],
		);

		const first = tasks.listTasks({ limit: 2 });
		assert.equal(first.tasks.length, 2);
		assert.ok(first.next);
		const second = tasks.listTasks({ limit: 2, cursor: first.next ?? "" });
		assert.equal(second.tasks.length, 1);
		assert.equal(second.next, null);
	});

	it("orders Today and Upcoming by the local day", () => {
		const overdue = tasks.createTask({ title: "Overdue", dueAt: "2026-10-30" });
		const today = tasks.createTask({ title: "Today", dueAt: "2026-11-01" });
		const tomorrow = tasks.createTask({ title: "Tomorrow", dueAt: "2026-11-02" });

		assert.deepEqual(
			tasks.listTasks({ view: "today", now: NOW }).tasks.map((task) => task.id).sort(),
			[overdue.id, today.id].sort(),
		);
		assert.deepEqual(
			tasks.listTasks({ view: "upcoming", now: NOW }).tasks.map((task) => task.id),
			[tomorrow.id],
		);
	});
});

describe("bulkApply", () => {
	it("reschedules 500 ids in one transaction, one activity row and one event", () => {
		const project = createProject({ name: "Bulk" });
		const ids: string[] = [];
		for (let i = 0; i < 500; i++) {
			ids.push(tasks.createTask({ title: `bulk ${i}`, projectId: project.id }).id);
		}

		const activityBefore = count("activity");
		const { events, off } = listen();
		try {
			const applied = tasks.bulkApply(ids, {
				dueAt: "2026-11-05T09:00:00.000Z",
				dueHasTime: true,
			});
			assert.equal(applied, 500);
			assert.equal(count("activity"), activityBefore + 1);
			assert.equal(events.length, 1);

			const rows = waffleDb()
				.prepare("SELECT due_at, due_has_time, due_timezone FROM tasks WHERE project_id = ?")
				.all(project.id) as unknown as {
				due_at: string;
				due_has_time: number;
				due_timezone: string;
			}[];
			assert.equal(rows.length, 500);
			assert.ok(rows.every((row) => row.due_at === "2026-11-05T09:00:00.000Z"));
			assert.ok(rows.every((row) => row.due_has_time === 1));
			assert.ok(rows.every((row) => row.due_timezone === "Asia/Kuala_Lumpur"));
		} finally {
			off();
		}
	});

	it("returns 0 and writes nothing when no id matches", () => {
		const activityBefore = count("activity");
		const { events, off } = listen();
		try {
			assert.equal(tasks.bulkApply(["missing"], { priority: 1 }), 0);
			assert.equal(count("activity"), activityBefore);
			assert.equal(events.length, 0);
		} finally {
			off();
		}
	});
});
