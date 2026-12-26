/**
 * Segment 11 · task 11.4 — quiet hours.
 *
 * Design §11.3 / brief 11.4, pinned:
 *   • a P2 reminder at 02:00 is DEFERRED to the window's end (07:00) — the
 *     notifications row is written then, not now;
 *   • a P1 reminder fires at 02:00;
 *   • with `p1Exempt` off, P1 defers too;
 *   • the deferred fire is NOT duplicated when the window opens (one row);
 *   • a host that was off past the window's end still fires ONCE, with the
 *     deferred instant as its logical fire time;
 *   • the schedule payload the phone arms carries the same deferred instant,
 *     and a recurring series inside one window arms once, not once per tick.
 *
 * All local instants below are Asia/Kuala_Lumpur (UTC+8).
 * Hermetic: LH_DATA_DIR (and the settings file) before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-quiet-hours-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { deferForQuietHours, quietHoursEnd } = await import("../src/core/waffle/notify.ts");
const tasks = await import("../src/server/waffle/tasks.ts");
const reminders = await import("../src/server/waffle/reminders.ts");
const scheduler = await import("../src/server/waffle/scheduler.ts");
const notifications = await import("../src/server/waffle/notifications.ts");

const TZ = "Asia/Kuala_Lumpur";
/** Sun 1 Nov 2026: 17:55Z is Mon 2 Nov 01:55 local. */
const BEFORE = new Date("2026-11-01T17:55:00.000Z");
/** Mon 2 Nov 2026, 02:00 local. */
const AT_2AM = new Date("2026-11-01T18:00:00.000Z");
/** Mon 2 Nov 2026, 02:30 local. */
const AT_230 = new Date("2026-11-01T18:30:00.000Z");
/** Mon 2 Nov 2026, 07:00 local — the window's exclusive end. */
const AT_7AM = new Date("2026-11-01T23:00:00.000Z");
/** Mon 2 Nov 2026, 08:00 local. */
const AT_8AM = new Date("2026-11-02T00:00:00.000Z");
/** The factory quiet window (design §7.5). */
const FACTORY_QUIET = { from: "23:00", to: "07:00", p1Exempt: true };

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

function count(): number {
	const row = waffleDb().prepare("SELECT COUNT(*) AS n FROM notifications").get() as { n: number };
	return row.n;
}

function absoluteAt(triggerAt: Date, priority: 1 | 2 | 3 | 4 = 2, now: Date = BEFORE): string {
	const task = tasks.createTask({ title: "Quiet test", priority, now });
	const reminder = reminders.createReminder({
		taskId: task.id,
		kind: "absolute",
		triggerAt: triggerAt.toISOString(),
		now,
	});
	return reminder.id;
}

function rowFireAt(): string {
	const row = waffleDb().prepare("SELECT fire_at FROM notifications").get() as
		| { fire_at: string }
		| undefined;
	assert.ok(row !== undefined, "expected a notification row");
	return row.fire_at;
}

describe("the tick defers quiet hours", () => {
	it("a P2 reminder at 02:00 is deferred to 07:00 and fires once", () => {
		const id = absoluteAt(AT_2AM);
		assert.equal(scheduler.tick(AT_2AM), 0, "nothing is written inside the window");
		assert.equal(count(), 0);
		assert.equal(reminders.getReminder(id)?.nextFireAt, AT_7AM.toISOString());

		assert.equal(scheduler.tick(AT_230), 0, "still quiet");
		assert.equal(count(), 0);

		assert.equal(scheduler.tick(AT_7AM), 1, "fires when the window opens");
		assert.equal(count(), 1);
		assert.equal(rowFireAt(), AT_7AM.toISOString());

		assert.equal(scheduler.tick(AT_7AM), 0, "never duplicated on window open");
		assert.equal(scheduler.tick(AT_8AM), 0);
		assert.equal(count(), 1);
	});

	it("a P1 reminder fires at 02:00", () => {
		absoluteAt(AT_2AM, 1);
		assert.equal(scheduler.tick(AT_2AM), 1);
		assert.equal(rowFireAt(), AT_2AM.toISOString());
	});

	it("with p1Exempt off, P1 defers too", () => {
		writeSettings({ waffle: { quietHours: { p1Exempt: false } } });
		const id = absoluteAt(AT_2AM, 1);
		assert.equal(scheduler.tick(AT_2AM), 0);
		assert.equal(reminders.getReminder(id)?.nextFireAt, AT_7AM.toISOString());
		assert.equal(scheduler.tick(AT_7AM), 1);
		assert.equal(count(), 1);
	});

	it("a reminder outside the window fires immediately", () => {
		// 22:00 local on Sun 1 Nov.
		const tenPm = new Date("2026-11-01T14:00:00.000Z");
		absoluteAt(tenPm, 2, new Date("2026-11-01T13:55:00.000Z"));
		assert.equal(scheduler.tick(tenPm), 1);
		assert.equal(rowFireAt(), tenPm.toISOString());
	});

	it("fires once with the deferred instant when the host was off past the window", () => {
		absoluteAt(AT_2AM);
		assert.equal(scheduler.tick(AT_8AM), 1, "late, but exactly once");
		assert.equal(rowFireAt(), AT_7AM.toISOString(), "the logical fire time is 07:00");
		assert.equal(scheduler.tick(AT_8AM), 0);
		assert.equal(count(), 1);
	});

	it("handles a window that wraps midnight", () => {
		// Mon 2 Nov, 23:25 local; the trigger is 23:30, deferred to Tue 07:00.
		const before = new Date("2026-11-02T15:25:00.000Z");
		const trigger = new Date("2026-11-02T15:30:00.000Z");
		const deferred = new Date("2026-11-02T23:00:00.000Z");
		const id = absoluteAt(trigger, 2, before);
		assert.equal(scheduler.tick(trigger), 0);
		assert.equal(reminders.getReminder(id)?.nextFireAt, deferred.toISOString());
		assert.equal(scheduler.tick(deferred), 1);
		assert.equal(rowFireAt(), deferred.toISOString());
	});

	it("honours a custom quiet window from settings", () => {
		writeSettings({ waffle: { quietHours: { from: "01:00", to: "05:00" } } });
		const id = absoluteAt(AT_2AM);
		assert.equal(scheduler.tick(AT_2AM), 0);
		// 05:00 local is 21:00Z.
		const fiveAm = new Date("2026-11-01T21:00:00.000Z");
		assert.equal(reminders.getReminder(id)?.nextFireAt, fiveAm.toISOString());
		assert.equal(scheduler.tick(fiveAm), 1);
	});
});

describe("the schedule payload defers too", () => {
	it("a P2 occurrence inside the window arms at its end", () => {
		absoluteAt(AT_2AM, 2);
		const occurrences = notifications.scheduleOccurrences({
			from: new Date(AT_2AM.getTime() - 3_600_000).toISOString(),
			to: new Date(AT_7AM.getTime() + 3_600_000).toISOString(),
			device: "phone-a",
		});
		assert.deepEqual(
			occurrences.map((occurrence) => occurrence.fireAt),
			[AT_7AM.toISOString()],
		);
	});

	it("a P1 occurrence stays at its instant", () => {
		absoluteAt(AT_2AM, 1);
		const occurrences = notifications.scheduleOccurrences({
			from: new Date(AT_2AM.getTime() - 3_600_000).toISOString(),
			to: new Date(AT_7AM.getTime() + 3_600_000).toISOString(),
		});
		assert.deepEqual(
			occurrences.map((occurrence) => occurrence.fireAt),
			[AT_2AM.toISOString()],
		);
	});

	it("a recurring series inside one window arms ONE alarm, not one per occurrence", () => {
		const task = tasks.createTask({ title: "Hourly quiet", now: BEFORE });
		reminders.createReminder({
			taskId: task.id,
			kind: "recurring",
			rrule: "FREQ=HOURLY",
			rruleDtstart: "2026-11-01T15:00:00.000Z", // 23:00 local
			now: BEFORE,
		});
		const occurrences = notifications.scheduleOccurrences({
			from: "2026-11-01T15:00:00.000Z",
			to: "2026-11-01T23:00:00.000Z",
		});
		assert.equal(occurrences.length, 1);
		assert.equal(occurrences[0]?.fireAt, AT_7AM.toISOString());
	});
});

describe("pure quiet-hours helpers", () => {
	it("the window end is exclusive", () => {
		assert.equal(
			quietHoursEnd(AT_2AM, FACTORY_QUIET, TZ)?.toISOString(),
			AT_7AM.toISOString(),
		);
		assert.equal(quietHoursEnd(AT_7AM, FACTORY_QUIET, TZ), null, "07:00 is outside");
		assert.equal(quietHoursEnd(new Date("2026-11-01T14:00:00.000Z"), FACTORY_QUIET, TZ), null);
	});

	it("P1 is exempt only when the setting says so", () => {
		assert.equal(
			deferForQuietHours(AT_2AM, 1, FACTORY_QUIET, TZ).toISOString(),
			AT_2AM.toISOString(),
		);
		assert.equal(
			deferForQuietHours(AT_2AM, 1, { ...FACTORY_QUIET, p1Exempt: false }, TZ).toISOString(),
			AT_7AM.toISOString(),
		);
		assert.equal(
			deferForQuietHours(AT_2AM, 4, FACTORY_QUIET, TZ).toISOString(),
			AT_7AM.toISOString(),
		);
	});

	it("an empty or invalid window defers nothing", () => {
		const empty = { from: "07:00", to: "07:00", p1Exempt: true };
		assert.equal(deferForQuietHours(AT_2AM, 2, empty, TZ).toISOString(), AT_2AM.toISOString());
		const broken = { from: "nonsense", to: "07:00", p1Exempt: true };
		assert.equal(deferForQuietHours(AT_2AM, 2, broken, TZ).toISOString(), AT_2AM.toISOString());
	});
});
