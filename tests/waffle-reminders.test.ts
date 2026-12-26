/**
 * Segment 09 · task 09.4 — reminder CRUD and automatic reminders.
 *
 * The plan's Step 1 list: adding a due time creates the default relative
 * reminder ONCE (an edit must not add a second, deleting it must not bring
 * it back), multiple reminders per task are allowed, deleting a task deletes
 * its reminders, every reminder recomputes `next_fire_at` on a due change
 * and on snooze, and a location reminder requires lat/lng/radius.
 *
 * Hermetic: LH_DATA_DIR (and the settings file) before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-reminders-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { WaffleNotFoundError, WaffleValidationError } = await import(
	"../src/server/waffle/entries.ts"
);
const { writeSettings } = await import("../src/store/settings.ts");
const { subscribe } = await import("../src/core/events.ts");
const tasks = await import("../src/server/waffle/tasks.ts");
const reminders = await import("../src/server/waffle/reminders.ts");

/** Sun 1 Nov 2026, 10:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T02:00:00.000Z");
/** 17:00 local on the same day. */
const DUE_TODAY = "2026-11-01T09:00:00.000Z";

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
	fs.rmSync(SETTINGS_FILE, { force: true });
}

beforeEach(freshDb);

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function count(table: "reminders" | "activity"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

function listen(): { events: ServerEvent[]; off: () => void } {
	const events: ServerEvent[] = [];
	const off = subscribe((event) => events.push(event));
	return { events, off };
}

function timedTask(title = "Timed task"): ReturnType<typeof tasks.createTask> {
	return tasks.createTask({ title, dueAt: DUE_TODAY, dueHasTime: true, now: NOW });
}

describe("reminder kinds", () => {
	it("absolute fires at its trigger instant", () => {
		const task = tasks.createTask({ title: "Call the bank", now: NOW });
		const reminder = reminders.createReminder({
			taskId: task.id,
			kind: "absolute",
			triggerAt: "2026-11-03T09:00:00.000Z",
			now: NOW,
		});
		assert.equal(reminder.kind, "absolute");
		assert.equal(reminder.nextFireAt, "2026-11-03T09:00:00.000Z");
		assert.deepEqual(
			reminders.listReminders({ taskId: task.id }).map((row) => row.id),
			[reminder.id],
		);
	});

	it("relative fires offset minutes before the due time", () => {
		const task = tasks.createTask({ title: "Send the file", now: NOW });
		tasks.updateTask(task.id, { dueAt: DUE_TODAY, dueHasTime: true }, { now: NOW });
		const reminder = reminders.createReminder({
			taskId: task.id,
			kind: "relative",
			offsetMin: 120,
			now: NOW,
		});
		assert.equal(reminder.nextFireAt, "2026-11-01T07:00:00.000Z", "17:00 − 2 h");
		assert.equal(reminder.nextFireOccurrence, DUE_TODAY);
	});

	it("recurring uses its own rule from the reference instant", () => {
		const task = tasks.createTask({ title: "Water", now: NOW });
		const reminder = reminders.createReminder({
			taskId: task.id,
			kind: "recurring",
			rrule: "FREQ=DAILY",
			rruleDtstart: "2026-11-01T09:00:00.000Z",
			now: NOW,
		});
		assert.notEqual(reminder.nextFireAt, null);
		assert.ok(
			(reminder.nextFireAt ?? "") > NOW.toISOString(),
			"the recurrence expander only looks forward",
		);
	});

	it("location needs lat/lng, defaults the radius and never fires on the host", () => {
		const task = tasks.createTask({ title: "At the shop", now: NOW });
		assert.throws(
			() => reminders.createReminder({ taskId: task.id, kind: "location" }),
			WaffleValidationError,
		);
		const reminder = reminders.createReminder({
			taskId: task.id,
			kind: "location",
			latitude: 3.139,
			longitude: 101.6869,
			placeLabel: "Library",
			now: NOW,
		});
		assert.equal(reminder.radiusM, 150);
		assert.equal(reminder.nextFireAt, null, "the phone owns the geofence");
	});

	it("rejects the missing field of each kind", () => {
		const task = tasks.createTask({ title: "Shapes", now: NOW });
		assert.throws(
			() => reminders.createReminder({ taskId: task.id, kind: "absolute" }),
			WaffleValidationError,
		);
		assert.throws(
			() => reminders.createReminder({ taskId: task.id, kind: "relative" }),
			WaffleValidationError,
		);
		assert.throws(
			() => reminders.createReminder({ taskId: task.id, kind: "recurring", rrule: "nonsense" }),
			WaffleValidationError,
		);
		assert.throws(
			() => reminders.createReminder({ taskId: "missing", kind: "absolute", triggerAt: DUE_TODAY }),
			WaffleNotFoundError,
		);
	});

	it("allows several reminders on one task", () => {
		const task = tasks.createTask({ title: "Two bells", now: NOW });
		reminders.createReminder({
			taskId: task.id,
			kind: "absolute",
			triggerAt: DUE_TODAY,
			now: NOW,
		});
		reminders.createReminder({ taskId: task.id, kind: "relative", offsetMin: 30, now: NOW });
		assert.equal(reminders.listReminders({ taskId: task.id }).length, 2);
		assert.equal(tasks.getTask(task.id)?.reminders.length, 2, "a task read includes its reminders");
	});
});

describe("automatic reminders (R1)", () => {
	it("adds exactly one relative reminder at the default offset when a due time appears", () => {
		const task = timedTask();
		assert.equal(task.reminders.length, 1);
		const auto = task.reminders[0];
		assert.equal(auto?.kind, "relative");
		assert.equal(auto?.offsetMin, 30);
		assert.equal(auto?.nextFireAt, "2026-11-01T08:30:00.000Z", "30 min before 17:00 local");

		const renamed = tasks.updateTask(task.id, { title: "Renamed" });
		assert.equal(renamed.reminders.length, 1, "an edit must not add a second");
	});

	it("moves with a due-time change without duplicating", () => {
		const task = timedTask();
		const updated = tasks.updateTask(task.id, { dueAt: "2026-11-02T09:00:00.000Z" });
		assert.equal(updated.reminders.length, 1);
		assert.equal(updated.reminders[0]?.nextFireAt, "2026-11-02T08:30:00.000Z");
	});

	it("is not recreated after the automatic reminder is deleted", () => {
		const task = timedTask();
		const autoId = task.reminders[0]?.id ?? "";
		reminders.deleteReminder(autoId);
		assert.equal(reminders.listReminders({ taskId: task.id }).length, 0);

		const updated = tasks.updateTask(task.id, { title: "Still gone", dueAt: "2026-11-02T09:00:00.000Z" });
		assert.equal(updated.reminders.length, 0, "the activity marker prevents a resurrection");
	});

	it("is disabled by settings.waffle.defaultReminderOffsetMin = 0", () => {
		writeSettings({ waffle: { defaultReminderOffsetMin: 0 } });
		assert.equal(timedTask().reminders.length, 0);
	});

	it("the public hook is idempotent (segment 11/13 use it)", () => {
		const task = timedTask();
		tasks.refreshTaskReminderRules(task.id, NOW);
		tasks.refreshTaskReminderRules(task.id, NOW);
		assert.equal(tasks.getTask(task.id)?.reminders.length, 1);
	});

	it("is not created for an all-day due date", () => {
		const task = tasks.createTask({ title: "All day", dueAt: "2026-11-02", now: NOW });
		assert.equal(task.reminders.length, 0, "R1 is about a due TIME");
	});
});

describe("next_fire_at recomputation", () => {
	it("moves when the task's due time moves", () => {
		const task = timedTask();
		const manual = reminders.createReminder({
			taskId: task.id,
			kind: "relative",
			offsetMin: 120,
			now: NOW,
		});
		assert.equal(manual.nextFireAt, "2026-11-01T07:00:00.000Z");

		tasks.updateTask(task.id, { dueAt: "2026-11-04T09:00:00.000Z" }, { now: NOW });
		assert.equal(reminders.getReminder(manual.id)?.nextFireAt, "2026-11-04T07:00:00.000Z");
	});

	it("recomputes on a reminder edit and clears on disable", () => {
		const task = timedTask();
		const reminder = reminders.createReminder({
			taskId: task.id,
			kind: "relative",
			offsetMin: 60,
			now: NOW,
		});
		const changed = reminders.updateReminder(reminder.id, { offsetMin: 15 }, { now: NOW });
		assert.equal(changed.nextFireAt, "2026-11-01T08:45:00.000Z");

		const disabled = reminders.updateReminder(reminder.id, { enabled: false }, { now: NOW });
		assert.equal(disabled.nextFireAt, null);
	});

	it("snoozes every enabled reminder of the task and re-arms", () => {
		const task = timedTask();
		const until = new Date(NOW.getTime() + 10 * 60_000).toISOString();
		const result = reminders.snoozeTaskReminders(task.id, { minutes: 10, now: NOW });
		assert.equal(result.snoozed, 1);
		assert.equal(result.until, until);

		const [reminder] = tasks.getTask(task.id)?.reminders ?? [];
		assert.equal(reminder?.snoozedUntil, until);
		assert.equal(reminder?.nextFireAt, until, "the snooze instant wins over the schedule");

		const explicit = reminders.snoozeTaskReminders(task.id, {
			until: "2026-11-05T01:00:00.000Z",
			now: NOW,
		});
		assert.equal(explicit.until, "2026-11-05T01:00:00.000Z");
		assert.equal(explicit.snoozed, 1, "the task has one enabled reminder");
	});

	it("validates snooze minutes", () => {
		const task = timedTask();
		assert.throws(
			() => reminders.snoozeTaskReminders(task.id, { minutes: 0 }),
			WaffleValidationError,
		);
	});
});

describe("deletion and events", () => {
	it("deleting a task deletes its reminders", () => {
		const task = timedTask();
		assert.equal(count("reminders"), 1);
		tasks.deleteTask(task.id, { hard: true });
		assert.equal(count("reminders"), 0);
	});

	it("archiving a task cancels its reminders without deleting them", () => {
		const task = timedTask();
		tasks.deleteTask(task.id);
		assert.equal(count("reminders"), 1);
		assert.equal(tasks.getTask(task.id)?.reminders[0]?.nextFireAt, null);
	});

	it("writes one activity row and emits one waffle-changed per reminder mutation", () => {
		const task = tasks.createTask({ title: "Audit", now: NOW });
		const activityBefore = count("activity");
		const { events, off } = listen();
		try {
			const reminder = reminders.createReminder({
				taskId: task.id,
				kind: "relative",
				offsetMin: 30,
				now: NOW,
			});
			assert.equal(count("activity"), activityBefore + 1);
			reminders.updateReminder(reminder.id, { offsetMin: 45 }, { now: NOW });
			assert.equal(count("activity"), activityBefore + 2);
			reminders.deleteReminder(reminder.id);
			assert.equal(count("activity"), activityBefore + 3);
			assert.deepEqual(
				events.map((event) => event.type),
				["waffle-changed", "waffle-changed", "waffle-changed"],
			);
		} finally {
			off();
		}
	});

	it("is idempotent on the create key", () => {
		const task = tasks.createTask({ title: "Idem", now: NOW });
		const first = reminders.createReminder({
			taskId: task.id,
			kind: "relative",
			offsetMin: 30,
			idempotencyKey: "r1",
			now: NOW,
		});
		const second = reminders.createReminder({
			taskId: task.id,
			kind: "relative",
			offsetMin: 30,
			idempotencyKey: "r1",
			now: NOW,
		});
		assert.deepEqual(second, first);
		assert.equal(count("reminders"), 1);
	});
});
