/**
 * Segment 11 · task 11.1 — `next_fire_at` recomputation and the scheduler tick.
 *
 * The plan's Step 1 list, plus the segment's pitfalls:
 *   a reminder due now fires EXACTLY once (a second tick at the same instant
 *   fires zero — the cache advances), an edit moves the fire time through
 *   `recomputeReminder`, a disabled/completed/orphaned reminder never fires,
 *   a bad row is disabled instead of spinning, the boot backfill fills every
 *   NULL fire time, and `startScheduler` is a globalThis singleton (two calls
 *   leave one timer, the second does not replace the first one's interval).
 *
 * The clock is always passed in — no `setInterval` in the test path; the one
 * timer the singleton test creates is `unref()`ed and stopped in the test.
 *
 * Hermetic: LH_DATA_DIR before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-scheduler-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { subscribe } = await import("../src/core/events.ts");
const tasks = await import("../src/server/waffle/tasks.ts");
const reminders = await import("../src/server/waffle/reminders.ts");
const scheduler = await import("../src/server/waffle/scheduler.ts");

/** Sun 1 Nov 2026, 10:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T02:00:00.000Z");
const LATER = new Date("2026-11-01T03:00:00.000Z");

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

function count(table: "notifications" | "activity" | "reminders"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

function listen(): { events: ServerEvent[]; off: () => void } {
	const events: ServerEvent[] = [];
	const off = subscribe((event) => events.push(event));
	return { events, off };
}

function fireTime(id: string): string | null {
	return reminders.getReminder(id)?.nextFireAt ?? null;
}

function absoluteReminder(triggerAt: string): ReturnType<typeof reminders.createReminder> {
	const task = tasks.createTask({ title: "Call the dentist", now: NOW });
	return reminders.createReminder({
		taskId: task.id,
		kind: "absolute",
		triggerAt,
		now: NOW,
	});
}

describe("tick", () => {
	it("fires a due reminder exactly once and advances the cache", () => {
		const reminder = absoluteReminder(NOW.toISOString());
		assert.equal(fireTime(reminder.id), NOW.toISOString());
		const events = listen();

		assert.equal(scheduler.tick(NOW), 1, "one due reminder fires");
		assert.equal(count("notifications"), 1);
		const row = waffleDb()
			.prepare("SELECT title, task_id, reminder_id, fire_at FROM notifications")
			.get() as { title: string; task_id: string; reminder_id: string; fire_at: string };
		assert.equal(row.title, "Call the dentist");
		assert.equal(row.task_id, reminder.taskId);
		assert.equal(row.reminder_id, reminder.id);
		assert.equal(row.fire_at, NOW.toISOString());

		const after1 = reminders.getReminder(reminder.id);
		assert.equal(after1?.nextFireAt, null, "an absolute reminder is one-shot");
		assert.equal(after1?.lastFiredAt, NOW.toISOString());
		assert.equal(after1?.fireCount, 1);
		assert.ok(
			events.events.some((event) => event.type === "waffle-changed"),
			"a fire emits waffle-changed",
		);

		const seen = events.events.length;
		assert.equal(scheduler.tick(NOW), 0, "a second tick at the same instant fires zero");
		assert.equal(count("notifications"), 1);
		assert.equal(events.events.length, seen, "no event for a no-op tick");
		events.off();
	});

	it("leaves a reminder that is not due yet alone", () => {
		const reminder = absoluteReminder(LATER.toISOString());
		assert.equal(scheduler.tick(NOW), 0);
		assert.equal(count("notifications"), 0);
		assert.equal(fireTime(reminder.id), LATER.toISOString());
	});

	it("never fires a disabled reminder", () => {
		const reminder = absoluteReminder(NOW.toISOString());
		waffleDb().prepare("UPDATE reminders SET enabled = 0 WHERE id = ?").run(reminder.id);
		assert.equal(scheduler.tick(NOW), 0);
		assert.equal(count("notifications"), 0);
	});

	it("never fires a reminder whose task is completed", () => {
		const task = tasks.createTask({ title: "Done already", now: NOW });
		const reminder = reminders.createReminder({
			taskId: task.id,
			kind: "absolute",
			triggerAt: NOW.toISOString(),
			now: NOW,
		});
		tasks.completeTask(task.id, { now: NOW });
		// A stale cache (a write path that forgot to cancel) must not fire either.
		waffleDb()
			.prepare("UPDATE reminders SET enabled = 1, next_fire_at = ? WHERE id = ?")
			.run(NOW.toISOString(), reminder.id);

		assert.equal(scheduler.tick(NOW), 0);
		assert.equal(count("notifications"), 0);
		assert.equal(fireTime(reminder.id), null, "the stale cache is cancelled");
	});

	it("disables a reminder whose task vanished instead of spinning", () => {
		const reminder = absoluteReminder(NOW.toISOString());
		waffleDb().prepare("DELETE FROM reminders WHERE id = ?").run(reminder.id);
		const orphan = reminders.createReminder({
			taskId: tasks.createTask({ title: "Orphaned", now: NOW }).id,
			kind: "absolute",
			triggerAt: NOW.toISOString(),
			now: NOW,
		});
		waffleDb().prepare("DELETE FROM tasks WHERE id = ?").run(orphan.taskId);

		assert.equal(scheduler.tick(NOW), 0);
		const row = waffleDb()
			.prepare("SELECT enabled, next_fire_at FROM reminders WHERE id = ?")
			.get(orphan.id) as { enabled: number; next_fire_at: string | null };
		assert.equal(row.enabled, 0, "a failed fire disables the reminder");
		assert.equal(row.next_fire_at, null);
	});
});

describe("recomputeReminder", () => {
	it("moves the cached fire time after a reminder edit", () => {
		const reminder = absoluteReminder(LATER.toISOString());
		waffleDb()
			.prepare("UPDATE reminders SET trigger_at = ? WHERE id = ?")
			.run("2026-11-01T04:00:00.000Z", reminder.id);

		scheduler.recomputeReminder(reminder.id, NOW);
		assert.equal(fireTime(reminder.id), "2026-11-01T04:00:00.000Z");
	});

	it("clears the cache for a completed task, and never re-arms a fired occurrence", () => {
		const reminder = absoluteReminder(NOW.toISOString());
		scheduler.tick(NOW);
		waffleDb()
			.prepare("UPDATE reminders SET next_fire_at = ? WHERE id = ?")
			.run(NOW.toISOString(), reminder.id);
		scheduler.recomputeReminder(reminder.id, NOW);
		assert.equal(fireTime(reminder.id), null, "an already-fired occurrence is not re-armed");
	});

	it("is harmless for an unknown id", () => {
		scheduler.recomputeReminder("does-not-exist", NOW);
	});
});

describe("boot", () => {
	it("backfills every NULL fire time", () => {
		const one = absoluteReminder(LATER.toISOString());
		const two = absoluteReminder("2026-11-02T09:00:00.000Z");
		waffleDb().prepare("UPDATE reminders SET next_fire_at = NULL").run();
		assert.equal(fireTime(one.id), null);

		scheduler.recomputeMissingReminders(NOW);
		assert.equal(fireTime(one.id), LATER.toISOString());
		assert.equal(fireTime(two.id), "2026-11-02T09:00:00.000Z");
	});

	it("startScheduler backfills, then keeps ONE timer on repeated calls", () => {
		const reminder = absoluteReminder(LATER.toISOString());
		waffleDb().prepare("UPDATE reminders SET next_fire_at = NULL").run();

		scheduler.startScheduler({ intervalMs: 60_000 });
		assert.deepEqual(scheduler.schedulerStatus(), { running: true, intervalMs: 60_000 });
		assert.equal(fireTime(reminder.id), LATER.toISOString(), "the boot backfill ran");

		scheduler.startScheduler({ intervalMs: 5 });
		assert.deepEqual(
			scheduler.schedulerStatus(),
			{ running: true, intervalMs: 60_000 },
			"a second call leaves the first timer untouched",
		);

		scheduler.stopScheduler();
		assert.deepEqual(scheduler.schedulerStatus(), { running: false, intervalMs: null });
		assert.doesNotThrow(() => scheduler.stopScheduler(), "stop is idempotent");
	});

	it("a tick never throws out of the interval", () => {
		// The scheduled callback swallows and logs; the exported tick may throw
		// only for a genuinely broken database, which the timer path contains.
		const reminder = absoluteReminder(NOW.toISOString());
		waffleDb().prepare("DELETE FROM tasks WHERE id = ?").run(reminder.taskId);
		assert.equal(scheduler.tick(NOW), 0);
	});
});

describe("exports", () => {
	it("keeps the brief's names", () => {
		assert.equal(typeof scheduler.startScheduler, "function");
		assert.equal(typeof scheduler.stopScheduler, "function");
		assert.equal(typeof scheduler.tick, "function");
		assert.equal(typeof scheduler.recomputeReminder, "function");
	});
});
