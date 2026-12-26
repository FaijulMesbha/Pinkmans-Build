/**
 * Segment 11 · task 11.2 — the notification outbox.
 *
 * The plan's Step 1 list, plus the segment's two awkward cases:
 *   a fire writes ONE notifications row (title/body from the pure copy) and
 *   emits waffle-changed; `pullNotifications` is ordered, cursor-idempotent,
 *   excludes acked rows and never shows another device's row; acking
 *   "complete" completes the task and cancels the siblings; acking "snooze"
 *   moves the fire time; acking "dismiss" only acks; a task with a due time
 *   but no reminder still fires its automatic reminder (09.4); and a reminder
 *   whose task has no due time still fires.
 *
 * Hermetic: LH_DATA_DIR (and the settings file) before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-notifications-test-"));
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
const scheduler = await import("../src/server/waffle/scheduler.ts");
const notifications = await import("../src/server/waffle/notifications.ts");

/** Sun 1 Nov 2026, 10:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T02:00:00.000Z");
/** 17:00 local on the same day. */
const DUE_TODAY = "2026-11-01T09:00:00.000Z";
/** The automatic reminder 30 min before DUE_TODAY. */
const AUTO_FIRE = "2026-11-01T08:30:00.000Z";
const PLUS_10M = new Date("2026-11-01T02:10:00.000Z");

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
	fs.rmSync(SETTINGS_FILE, { force: true });
}

beforeEach(freshDb);

after(() => {
	scheduler.stopScheduler();
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function count(table: "notifications" | "activity" | "task_completions"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

function listen(): { events: ServerEvent[]; off: () => void } {
	const events: ServerEvent[] = [];
	const off = subscribe((event) => events.push(event));
	return { events, off };
}

/** A task without a due time plus one absolute reminder at `triggerAt`. */
function absoluteAt(
	triggerAt: string,
	title = "Call the dentist",
): { taskId: string; reminderId: string } {
	const task = tasks.createTask({ title, now: NOW });
	const reminder = reminders.createReminder({
		taskId: task.id,
		kind: "absolute",
		triggerAt,
		now: NOW,
	});
	return { taskId: task.id, reminderId: reminder.id };
}

describe("firing", () => {
	it("writes one outbox row, stamps the reminder and emits waffle-changed", () => {
		const task = tasks.createTask({
			title: "Call the dentist",
			dueAt: DUE_TODAY,
			dueHasTime: true,
			now: NOW,
		});
		// The automatic reminder from 09.4 is not due at NOW; only the absolute one is.
		const reminder = reminders.createReminder({
			taskId: task.id,
			kind: "absolute",
			triggerAt: NOW.toISOString(),
			now: NOW,
		});
		const events = listen();

		assert.equal(scheduler.tick(NOW), 1);
		const rows = notifications.pullNotifications(null);
		assert.equal(rows.length, 1);
		const row = rows[0];
		assert.ok(row !== undefined);
		assert.equal(row.title, "Call the dentist");
		assert.equal(row.body, "Due Nov 1 at 17:00", "the copy is local (17:00 MYT)");
		assert.equal(row.taskId, task.id);
		assert.equal(row.reminderId, reminder.id);
		assert.equal(row.fireAt, NOW.toISOString());
		assert.equal(row.deviceId, null, "the phone is the only notification device");
		assert.equal(row.ackedAt, null);

		const firedRow = reminders.getReminder(reminder.id);
		assert.equal(firedRow?.lastFiredAt, NOW.toISOString());
		assert.equal(firedRow?.fireCount, 1);
		assert.equal(firedRow?.nextFireAt, null);
		assert.ok(events.events.some((event) => event.type === "waffle-changed"));
		events.off();
	});

	it("a task with a due time but NO reminder still fires the automatic one (09.4)", () => {
		const task = tasks.createTask({
			title: "Automatic",
			dueAt: DUE_TODAY,
			dueHasTime: true,
			now: NOW,
		});
		assert.equal(reminders.listReminders({ taskId: task.id }).length, 1, "R1 added it");

		assert.equal(scheduler.tick(new Date(AUTO_FIRE)), 1);
		const rows = notifications.pullNotifications(null);
		assert.equal(rows.length, 1);
		assert.equal(rows[0]?.taskId, task.id);
		assert.equal(rows[0]?.fireAt, AUTO_FIRE);
	});

	it("a reminder whose task has NO due time still fires (absolute and recurring)", () => {
		const absolute = absoluteAt(NOW.toISOString());
		const recurringTask = tasks.createTask({ title: "Water the plants", now: NOW });
		reminders.createReminder({
			taskId: recurringTask.id,
			kind: "recurring",
			rrule: "FREQ=DAILY",
			rruleDtstart: "2026-11-01T09:00:00.000Z",
			now: NOW,
		});

		assert.equal(scheduler.tick(NOW), 1, "the absolute reminder fires");
		assert.equal(scheduler.tick(new Date("2026-11-01T09:00:00.000Z")), 1, "the recurring one fires");
		const rows = notifications.pullNotifications(null);
		assert.deepEqual(
			rows.map((row) => row.title),
			["Call the dentist", "Water the plants"],
		);
		assert.equal(absolute.taskId, rows[0]?.taskId);
	});

	it("a body-less task has a null body", () => {
		absoluteAt(NOW.toISOString());
		scheduler.tick(NOW);
		const row = notifications.pullNotifications(null)[0];
		assert.equal(row?.body, null);
	});
});

describe("pullNotifications", () => {
	it("orders by fire_at then id, is cursor-idempotent and excludes acked rows", () => {
		const first = absoluteAt("2026-11-01T03:00:00.000Z", "First");
		const second = absoluteAt("2026-11-01T04:00:00.000Z", "Second");
		scheduler.tick(new Date("2026-11-01T04:00:00.000Z"));

		const all = notifications.pullNotifications(null);
		assert.deepEqual(
			all.map((row) => row.title),
			["First", "Second"],
		);

		const cursor = "2026-11-01T03:00:00.000Z";
		const tail = notifications.pullNotifications(null, cursor);
		assert.deepEqual(
			tail.map((row) => row.title),
			["Second"],
			"strictly after the cursor",
		);
		assert.deepEqual(
			notifications.pullNotifications(null, cursor),
			tail,
			"the same cursor returns the same rows",
		);

		notifications.ack({
			notificationId: all[0]!.id,
			action: "dismiss",
			now: NOW,
		});
		assert.deepEqual(
			notifications.pullNotifications(null).map((row) => row.title),
			["Second"],
			"an acked row is not pulled again",
		);
		assert.equal(second.taskId, all[1]?.taskId);
		assert.equal(first.taskId, all[0]?.taskId);
	});

	it("shows only the requesting device's rows", () => {
		absoluteAt(NOW.toISOString());
		scheduler.tick(NOW);
		const broadcast = notifications.pullNotifications("phone-a");
		assert.equal(broadcast.length, 1, "a broadcast row reaches a device");

		waffleDb()
			.prepare(
				`INSERT INTO notifications (id, device_id, task_id, reminder_id, title, body, fire_at, delivered_at, acked_at, action)
				 VALUES ('other-row', 'phone-b', NULL, NULL, 'Other device', NULL, ?, NULL, NULL, NULL)`,
			)
			.run("2026-11-02T00:00:00.000Z");

		assert.deepEqual(
			notifications.pullNotifications("phone-a").map((row) => row.title),
			["Call the dentist"],
		);
		assert.equal(notifications.pullNotifications("phone-b").length, 2);
		assert.deepEqual(
			notifications.pullNotifications(null).map((row) => row.title),
			["Call the dentist"],
			"no device means broadcast rows only",
		);
	});

	it("rejects a bad cursor", () => {
		assert.throws(
			() => notifications.pullNotifications(null, "not-a-date"),
			WaffleValidationError,
		);
	});
});

describe("ack", () => {
	it("complete completes the task, cancels siblings and is idempotent", () => {
		const task = tasks.createTask({
			title: "Sibling test",
			dueAt: DUE_TODAY,
			dueHasTime: true,
			now: NOW,
		});
		const fired = reminders.createReminder({
			taskId: task.id,
			kind: "absolute",
			triggerAt: NOW.toISOString(),
			now: NOW,
		});
		const sibling = reminders.createReminder({
			taskId: task.id,
			kind: "absolute",
			triggerAt: "2026-11-02T09:00:00.000Z",
			now: NOW,
		});
		scheduler.tick(NOW);
		const [row] = notifications.pullNotifications(null);
		assert.ok(row !== undefined);

		const acked = notifications.ack({
			notificationId: row.id,
			action: "complete",
			now: NOW,
		});
		assert.equal(acked.action, "complete");
		assert.equal(acked.ackedAt, NOW.toISOString());

		const completed = tasks.getTask(task.id);
		assert.equal(completed?.completedAt, NOW.toISOString());
		assert.equal(count("task_completions"), 1);
		assert.equal(reminders.getReminder(fired.id)?.nextFireAt, null);
		assert.equal(reminders.getReminder(sibling.id)?.nextFireAt, null, "sibling cancelled");

		const again = notifications.ack({
			notificationId: row.id,
			action: "complete",
			now: new Date("2026-11-01T05:00:00.000Z"),
		});
		assert.equal(again.ackedAt, NOW.toISOString(), "the second ack is a no-op");
		assert.equal(count("task_completions"), 1, "the task did not complete twice");
	});

	it("snooze re-arms the reminder and fires again at the snooze instant", () => {
		const { reminderId } = absoluteAt(NOW.toISOString());
		scheduler.tick(NOW);
		const [first] = notifications.pullNotifications(null);
		assert.ok(first !== undefined);

		notifications.ack({
			notificationId: first.id,
			action: "snooze",
			at: PLUS_10M.toISOString(),
			now: NOW,
		});
		const reminder = reminders.getReminder(reminderId);
		assert.equal(reminder?.snoozedUntil, PLUS_10M.toISOString());
		assert.equal(reminder?.nextFireAt, PLUS_10M.toISOString());

		assert.equal(scheduler.tick(NOW), 0, "not due before the snooze instant");
		assert.equal(scheduler.tick(PLUS_10M), 1, "fires again at the snooze instant");
		assert.equal(count("notifications"), 2);
		const [again] = notifications.pullNotifications(null);
		assert.equal(again?.fireAt, PLUS_10M.toISOString());
		assert.equal(reminders.getReminder(reminderId)?.nextFireAt, null, "one-shot again");
		assert.equal(scheduler.tick(PLUS_10M), 0);
	});

	it("snooze defaults to settings.waffle.snoozeDefaultMin", () => {
		writeSettings({ waffle: { snoozeDefaultMin: 25 } });
		const { reminderId } = absoluteAt(NOW.toISOString());
		scheduler.tick(NOW);
		const [row] = notifications.pullNotifications(null);
		notifications.ack({ notificationId: row!.id, action: "snooze", now: NOW });
		const until = new Date(NOW.getTime() + 25 * 60_000).toISOString();
		assert.equal(reminders.getReminder(reminderId)?.snoozedUntil, until);
		assert.equal(reminders.getReminder(reminderId)?.nextFireAt, until);
	});

	it("dismiss only acks the row", () => {
		const { taskId } = absoluteAt(NOW.toISOString());
		scheduler.tick(NOW);
		const [row] = notifications.pullNotifications(null);
		assert.ok(row !== undefined);
		const acked = notifications.ack({ notificationId: row.id, action: "dismiss", now: NOW });
		assert.equal(acked.action, "dismiss");
		assert.equal(tasks.getTask(taskId)?.completedAt, null);
		assert.equal(notifications.pullNotifications(null).length, 0);
	});

	it("is idempotent per Idempotency-Key, returning the first result", () => {
		const { taskId } = absoluteAt(NOW.toISOString());
		scheduler.tick(NOW);
		const [row] = notifications.pullNotifications(null);
		assert.ok(row !== undefined);

		const first = notifications.ack({
			notificationId: row.id,
			action: "snooze",
			at: PLUS_10M.toISOString(),
			now: NOW,
			idempotencyKey: "ack-1",
			deviceId: "phone-a",
		});
		const replay = notifications.ack({
			notificationId: row.id,
			action: "complete",
			now: new Date("2026-11-01T06:00:00.000Z"),
			idempotencyKey: "ack-1",
			deviceId: "phone-a",
		});
		assert.equal(replay.action, "snooze", "the replay returns the first result");
		assert.equal(replay.ackedAt, first.ackedAt);
		assert.equal(tasks.getTask(taskId)?.completedAt, null, "the conflicting replay did nothing");
		assert.equal(count("task_completions"), 0);
	});

	it("404s an unknown notification and 400s a bad action", () => {
		assert.throws(
			() => notifications.ack({ notificationId: "nope", action: "dismiss" }),
			WaffleNotFoundError,
		);
		absoluteAt(NOW.toISOString());
		scheduler.tick(NOW);
		const [row] = notifications.pullNotifications(null);
		assert.throws(
			() =>
				notifications.ack({
					notificationId: row!.id,
					action: "explode" as never,
				}),
			WaffleValidationError,
		);
	});
});
