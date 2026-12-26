/**
 * Segment 09 · task 09.3 — completion and recurrence advance.
 *
 * The plan's Step 1 list: a fixed recurring completion writes
 * `task_completions` for the OLD occurrence and advances `due_at` to the
 * next one, cancelling that occurrence's reminders; an `every!` task anchors
 * the advance on the completion instant; un-completing restores the
 * previous occurrence and re-arms the reminders; a non-recurring task just
 * completes; an uncompletable task never does. Completing twice in the same
 * second must not advance twice.
 *
 * Reminder rows are seeded with SQL here ON PURPOSE: the reminder store
 * arrives in task 09.4, and this file pins how COMPLETION treats rows that
 * the scheduler already owns.
 *
 * Hermetic: LH_DATA_DIR before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-task-complete-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { subscribe } = await import("../src/core/events.ts");
const tasks = await import("../src/server/waffle/tasks.ts");

/** Sun 1 Nov 2026, 10:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T02:00:00.000Z");
/** 17:00 local on the same day. */
const DUE_TODAY = "2026-11-01T09:00:00.000Z";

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

function count(table: "tasks" | "task_completions" | "activity"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

interface SeededReminder {
	id: string;
	next_fire_at: string | null;
	next_fire_occurrence: string | null;
	snoozed_until: string | null;
}

/** See the file header: reminders have no store until 09.4. */
function seedReminder(taskId: string, offsetMin: number | null, nextFireAt: string | null): string {
	const id = `rem-${Math.random().toString(36).slice(2)}`;
	waffleDb()
		.prepare(
			"INSERT INTO reminders (id, task_id, kind, offset_min, enabled, next_fire_at, next_fire_occurrence, snoozed_until, fire_count, created_at, updated_at) VALUES (?, ?, 'relative', ?, 1, ?, ?, NULL, 0, ?, ?)",
		)
		.run(id, taskId, offsetMin, nextFireAt, null, NOW.toISOString(), NOW.toISOString());
	return id;
}

function reminder(id: string): SeededReminder {
	return waffleDb()
		.prepare(
			"SELECT id, next_fire_at, next_fire_occurrence, snoozed_until FROM reminders WHERE id = ?",
		)
		.get(id) as unknown as SeededReminder;
}

function listen(): { events: ServerEvent[]; off: () => void } {
	const events: ServerEvent[] = [];
	const off = subscribe((event) => events.push(event));
	return { events, off };
}

describe("fixed recurrence", () => {
	it("writes the completion for the old occurrence and advances due_at to the next one", () => {
		const task = tasks.createTask({
			title: "Water the plants",
			dueAt: DUE_TODAY,
			dueHasTime: true,
			recurrenceRule: "FREQ=DAILY",
		});

		const done = tasks.completeTask(task.id, { now: NOW });
		assert.equal(done.dueAt, "2026-11-02T09:00:00.000Z", "the next local day, same time");
		assert.equal(done.completedAt, null, "a recurring task is never left completed");
		assert.equal(done.completedCount, 1);

		const completions = waffleDb()
			.prepare("SELECT occurrence_at, completed_at FROM task_completions WHERE task_id = ?")
			.all(task.id) as unknown as { occurrence_at: string; completed_at: string }[];
		assert.equal(completions.length, 1);
		assert.equal(completions[0]?.occurrence_at, DUE_TODAY, "the completion belongs to the OLD occurrence");
		assert.equal(completions[0]?.completed_at, NOW.toISOString());
	});

	it("re-arms that task's reminders for the new occurrence", () => {
		const task = tasks.createTask({
			title: "Stretch",
			dueAt: DUE_TODAY,
			dueHasTime: true,
			recurrenceRule: "FREQ=DAILY",
		});
		const reminderId = seedReminder(task.id, 30, NOW.toISOString());

		tasks.completeTask(task.id, { now: NOW });
		const after = reminder(reminderId);
		assert.equal(after.next_fire_at, "2026-11-02T08:30:00.000Z", "30 min before the new due");
		assert.equal(after.next_fire_occurrence, "2026-11-02T09:00:00.000Z");
	});

	it("never advances twice for a retry inside the same second", () => {
		const task = tasks.createTask({
			title: "Journal",
			dueAt: DUE_TODAY,
			dueHasTime: true,
			recurrenceRule: "FREQ=DAILY",
		});
		const first = tasks.completeTask(task.id, { now: NOW });
		const second = tasks.completeTask(task.id, { now: NOW });

		assert.equal(second.dueAt, first.dueAt);
		assert.equal(second.completedCount, 1);
		assert.equal(count("task_completions"), 1, "one occurrence, one completion row");
	});

	it("completes for good when the series is exhausted", () => {
		const task = tasks.createTask({
			title: "One-shot series",
			dueAt: DUE_TODAY,
			dueHasTime: true,
			recurrenceRule: "FREQ=DAILY;COUNT=1",
		});
		const done = tasks.completeTask(task.id, { now: NOW });
		assert.equal(done.completedAt, NOW.toISOString());
	});
});

describe("completion-based recurrence", () => {
	it("anchors the next occurrence on the completion instant", () => {
		const task = tasks.createTask({
			title: "Review notes",
			dueAt: "2026-10-30T09:00:00.000Z",
			dueHasTime: true,
			recurrenceRule: "FREQ=DAILY",
			recurrenceMode: "completion",
		});
		const done = tasks.completeTask(task.id, { now: NOW });
		assert.equal(done.dueAt, "2026-11-02T02:00:00.000Z", "exactly one local day after completion");
		assert.equal(done.completedAt, null);
	});
});

describe("non-recurring completion", () => {
	it("stamps completed_at, writes one completion row and cancels the reminders", () => {
		const task = tasks.createTask({ title: "Post the form", dueAt: DUE_TODAY, dueHasTime: true });
		const reminderId = seedReminder(task.id, 30, NOW.toISOString());

		const done = tasks.completeTask(task.id, { now: NOW });
		assert.equal(done.completedAt, NOW.toISOString());
		assert.equal(done.completedCount, 1);
		assert.equal(done.dueAt, DUE_TODAY, "a non-recurring due date does not move");

		const after = reminder(reminderId);
		assert.equal(after.next_fire_at, null, "a completed occurrence must not fire");
		assert.equal(after.next_fire_occurrence, null);
		assert.equal(topCompletion(task.id)?.occurrence_at, DUE_TODAY);
	});

	it("ignores complete on an uncompletable task", () => {
		const task = tasks.createTask({ title: "Reference", uncompletable: true });
		const { events, off } = listen();
		try {
			const result = tasks.completeTask(task.id, { now: NOW });
			assert.equal(result.completedAt, null);
			assert.equal(result.completedCount, 0);
			assert.equal(count("task_completions"), 0);
			assert.equal(events.length, 0, "a no-op is not a mutation");
		} finally {
			off();
		}
	});

	it("never completes a parent's subtasks with it", () => {
		const parent = tasks.createTask({ title: "Parent" });
		const child = tasks.createTask({ title: "Child", parentId: parent.id });

		tasks.completeTask(parent.id, { now: NOW });
		assert.equal(tasks.getTask(child.id)?.completedAt, null);
	});

	it("is one activity row and one event; a second call is a silent no-op", () => {
		const task = tasks.createTask({ title: "Once" });
		const activityBefore = count("activity");
		const { events, off } = listen();
		try {
			tasks.completeTask(task.id, { now: NOW });
			assert.equal(count("activity"), activityBefore + 1);
			assert.equal(events.length, 1);
			tasks.completeTask(task.id, { now: new Date(NOW.getTime() + 60_000) });
			assert.equal(count("activity"), activityBefore + 1, "already completed: no second write");
			assert.equal(events.length, 1);
		} finally {
			off();
		}
	});
});

describe("un-complete", () => {
	it("clears completed_at, restores the previous due and re-arms the reminder", () => {
		const due = "2026-11-02T09:00:00.000Z";
		const task = tasks.createTask({ title: "Undo me", dueAt: due, dueHasTime: true });
		const reminderId = seedReminder(task.id, 30, NOW.toISOString());

		tasks.completeTask(task.id, { now: NOW });
		assert.equal(reminder(reminderId).next_fire_at, null);

		const restored = tasks.uncompleteTask(task.id, { now: NOW });
		assert.equal(restored.completedAt, null);
		assert.equal(restored.completedCount, 0);
		assert.equal(restored.dueAt, due, "the last completion row remembered the occurrence");
		assert.equal(reminder(reminderId).next_fire_at, "2026-11-02T08:30:00.000Z");
		assert.equal(count("task_completions"), 0, "the toggle undoes its completion row");
	});

	it("is a no-op on a task that is not completed", () => {
		const task = tasks.createTask({ title: "Not done" });
		const activityBefore = count("activity");
		const { events, off } = listen();
		try {
			const result = tasks.uncompleteTask(task.id, { now: NOW });
			assert.equal(result.completedAt, null);
			assert.equal(count("activity"), activityBefore);
			assert.equal(events.length, 0);
		} finally {
			off();
		}
	});
});

function topCompletion(taskId: string): { occurrence_at: string | null } | undefined {
	return waffleDb()
		.prepare("SELECT occurrence_at FROM task_completions WHERE task_id = ? LIMIT 1")
		.get(taskId) as { occurrence_at: string | null } | undefined;
}
