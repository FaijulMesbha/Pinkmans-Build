/**
 * The Personal tracker's reminder/integration layer: due-day reminders ride
 * the existing outbox + schedule + ack machinery with synthetic identity
 * (`task_id = item.id`, `reminder_id = "personal:<id>"`,
 * `personal_item_id = item.id`) so the shipped APK rings and can complete or
 * snooze with no mobile change.
 *
 * Fixed future dates (2027) so nothing rots. Hermetic: LH_DATA_DIR before the
 * first import, fresh database and settings per test.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-personal-reminders-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { subscribe } = await import("../src/core/events.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const store = await import("../src/server/waffle/personal.ts");
const notifications = await import("../src/server/waffle/notifications.ts");
const scheduler = await import("../src/server/waffle/scheduler.ts");

/** Mon 1 March 2027, 10:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2027-03-01T02:00:00.000Z");
/** 1 March + 7 days, 09:00 KL — the weekly item's first due instant. */
const FIRST_DUE = "2027-03-08T01:00:00.000Z";
/** Two local days after the due day, 09:00 KL (10 March). */
const LATE = new Date("2027-03-10T01:00:00.000Z");
/** 1 March + 3 days, 09:00 KL. */
const THREE_DAYS_DUE = "2027-03-04T01:00:00.000Z";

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

function count(table: "notifications" | "activity"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

function listen(): { events: ServerEvent[]; off: () => void } {
	const events: ServerEvent[] = [];
	const off = subscribe((event) => events.push(event));
	return { events, off };
}

function countChanged(events: ServerEvent[]): number {
	return events.filter((event) => event.type === "waffle-changed").length;
}

function createPeriodic(overrides: Record<string, unknown> = {}) {
	return store.createPersonalItem({
		name: "Water plants",
		kind: "periodic",
		intervalDays: 7,
		now: NOW,
		...overrides,
	});
}

/** Create a weekly item and check in on 1 March → armed for 8 March 09:00. */
function armedItem(overrides: Record<string, unknown> = {}) {
	const item = createPeriodic(overrides);
	const done = store.markPersonalDone(item.id, { at: NOW.toISOString(), now: NOW });
	return done.item;
}

function rawRow(id: string): { next_remind_at: string | null; last_reminded_for: string | null } {
	return waffleDb()
		.prepare("SELECT next_remind_at, last_reminded_for FROM personal_items WHERE id = ?")
		.get(id) as { next_remind_at: string | null; last_reminded_for: string | null };
}

describe("arming and firing", () => {
	it("arms a due-day reminder and lists it as due", () => {
		const item = armedItem();
		assert.equal(item.nextRemindAt, FIRST_DUE);
		assert.deepEqual(store.personalDueIds(new Date(FIRST_DUE)), [item.id]);
		assert.deepEqual(store.personalDueIds(new Date(NOW)), [], "not due yet");
	});

	it("fires once into the outbox with synthetic identity, then clears the cache", () => {
		const item = armedItem();
		const events = listen();
		try {
			assert.equal(scheduler.tick(new Date(FIRST_DUE)), 1);

			const rows = notifications.pullNotifications(null);
			assert.equal(rows.length, 1);
			const row = rows[0]!;
			assert.equal(row.title, "Water plants");
			assert.equal(row.body, "Due today · last done 7 days ago");
			assert.equal(row.taskId, item.id, "task_id is the synthetic item id");
			assert.equal(row.reminderId, `personal:${item.id}`);
			assert.equal(row.personalItemId, item.id);
			assert.equal(row.fireAt, FIRST_DUE, "fire_at is the scheduled instant");
			assert.equal(row.deviceId, null);
			assert.equal(row.deliveredAt, null);
			assert.equal(row.ackedAt, null);

			const stored = rawRow(item.id);
			assert.equal(stored.next_remind_at, null);
			assert.equal(stored.last_reminded_for, "2027-03-08");
			assert.equal(count("notifications"), 1);
			assert.equal(countChanged(events.events), 1, "one waffle-changed per fire");

			const seen = events.events.length;
			assert.equal(scheduler.tick(new Date(FIRST_DUE)), 0, "a second tick fires nothing");
			assert.equal(count("notifications"), 1);
			assert.equal(events.events.length, seen, "a no-op tick emits no event");
		} finally {
			events.off();
		}
	});

	it("a late fire keeps the scheduled instant but speaks in the present", () => {
		const item = armedItem();
		assert.equal(scheduler.tick(LATE), 1);

		const [row] = notifications.pullNotifications(null);
		assert.equal(row!.fireAt, FIRST_DUE, "the phone matches the scheduled instant");
		assert.equal(row!.body, "2 days overdue · last done 9 days ago");
		assert.equal(row!.personalItemId, item.id);
	});

	it("clears a corrupt due cache instead of rescanning it forever", () => {
		const item = armedItem();
		// Lexicographically due (so personalDueIds selects it) but unparseable.
		waffleDb()
			.prepare("UPDATE personal_items SET next_remind_at = ? WHERE id = ?")
			.run("0000-00-00T00:00:00.000Z", item.id);
		assert.deepEqual(store.personalDueIds(new Date(FIRST_DUE)), [item.id]);

		assert.equal(scheduler.tick(new Date(FIRST_DUE)), 0, "no notification, no throw");
		assert.equal(rawRow(item.id).next_remind_at, null, "the bad cache is cleared");
		assert.equal(count("notifications"), 0);

		assert.equal(scheduler.tick(new Date(FIRST_DUE)), 0, "the second tick is quiet too");
		assert.equal(count("notifications"), 0);
	});
});

describe("ack", () => {
	it("complete checks the item in and re-arms the next cycle", () => {
		const item = armedItem();
		scheduler.tick(new Date(FIRST_DUE));
		const [row] = notifications.pullNotifications(null);
		assert.equal(count("notifications"), 1, "one notification before the ack");

		const ackNow = new Date("2027-03-08T02:00:00.000Z");
		const acked = notifications.ack({ notificationId: row!.id, action: "complete", now: ackNow });
		assert.equal(acked.action, "complete");
		assert.notEqual(acked.ackedAt, null);

		const after = store.getPersonalItem(item.id)!;
		assert.equal(after.lastDoneAt, ackNow.toISOString());
		assert.equal(after.doneCount, 2, "the arm check-in plus this complete");
		assert.equal(
			after.nextRemindAt,
			"2027-03-15T01:00:00.000Z",
			"the next cycle is due at the same remind hour",
		);
		assert.deepEqual(notifications.pullNotifications(null), [], "the row is acked");
	});

	it("snooze moves the item cache and the schedule, then fires a new row there", () => {
		const item = armedItem();
		scheduler.tick(new Date(FIRST_DUE));
		const [first] = notifications.pullNotifications(null);

		const until = new Date("2027-03-08T02:00:00.000Z"); // one hour after the fire
		notifications.ack({
			notificationId: first!.id,
			action: "snooze",
			at: until.toISOString(),
			now: new Date(FIRST_DUE),
		});

		assert.equal(store.getPersonalItem(item.id)!.nextRemindAt, until.toISOString());
		const moved = notifications.scheduleOccurrences({
			from: "2027-03-08T00:00:00.000Z",
			to: "2027-03-09T00:00:00.000Z",
		});
		assert.deepEqual(
			moved.map((occurrence) => occurrence.fireAt),
			[until.toISOString()],
			"the schedule occurrence moved to the snooze instant",
		);

		assert.equal(scheduler.tick(new Date("2027-03-08T04:00:00.000Z")), 1);
		const rows = notifications.pullNotifications(null);
		assert.equal(rows.length, 1, "a new unacked row exists");
		assert.equal(rows[0]!.fireAt, until.toISOString());
		assert.notEqual(rows[0]!.id, first!.id);
		assert.equal(count("notifications"), 2);
		const firstStored = notifications.getNotification(first!.id)!;
		assert.equal(firstStored.action, "snooze");
		assert.notEqual(firstStored.ackedAt, null);
	});

	it("a stale snooze does not clobber a re-armed next cycle", () => {
		const item = armedItem();
		scheduler.tick(new Date(FIRST_DUE));
		const [stale] = notifications.pullNotifications(null);

		// An edit elsewhere re-arms the NEXT cycle while the old row is unacked.
		const NEXT = "2027-03-09T01:00:00.000Z"; // 1 March + 8 days, 09:00 KL
		const edited = store.updatePersonalItem(
			item.id,
			{ intervalDays: 8 },
			{ now: new Date(FIRST_DUE) },
		);
		assert.equal(edited.nextRemindAt, NEXT);

		const staleUntil = new Date("2027-03-08T02:00:00.000Z");
		notifications.ack({
			notificationId: stale!.id,
			action: "snooze",
			at: staleUntil.toISOString(),
			now: new Date(FIRST_DUE),
		});

		assert.equal(
			store.getPersonalItem(item.id)!.nextRemindAt,
			NEXT,
			"a stale snooze leaves the newer cycle alone",
		);
		assert.notEqual(notifications.getNotification(stale!.id)!.ackedAt, null);

		assert.equal(scheduler.tick(new Date(NEXT)), 1, "the real cycle still fires");
		const rows = notifications.pullNotifications(null);
		assert.equal(rows.length, 1);
		assert.equal(rows[0]!.fireAt, NEXT);
		assert.equal(rows[0]!.body, "Due today · last done 8 days ago");
		assert.ok(!rows[0]!.body!.includes("Due in"), "no wrong upcoming-cycle alert");
	});

	it("a stale snooze does not re-arm an item whose reminders were turned off", () => {
		const item = armedItem();
		scheduler.tick(new Date(FIRST_DUE));
		const [row] = notifications.pullNotifications(null);

		store.updatePersonalItem(item.id, { remind: false }, { now: new Date(FIRST_DUE) });
		assert.equal(store.getPersonalItem(item.id)!.nextRemindAt, null);

		const until = new Date("2027-03-08T02:00:00.000Z");
		const snoozed = notifications.ack({
			notificationId: row!.id,
			action: "snooze",
			at: until.toISOString(),
			now: new Date(FIRST_DUE),
		});
		assert.equal(snoozed.action, "snooze");
		assert.notEqual(snoozed.ackedAt, null);
		assert.equal(store.getPersonalItem(item.id)!.nextRemindAt, null, "nothing re-armed");

		assert.equal(scheduler.tick(until), 0, "a disabled reminder stays silent");
		assert.equal(count("notifications"), 1, "only the original fire exists");
	});

	it("dismiss acks a personal row without touching the cache", () => {
		const item = armedItem();
		scheduler.tick(new Date(FIRST_DUE));
		const [row] = notifications.pullNotifications(null);

		const dismissed = notifications.ack({
			notificationId: row!.id,
			action: "dismiss",
			now: new Date(FIRST_DUE),
		});
		assert.equal(dismissed.action, "dismiss");
		assert.notEqual(dismissed.ackedAt, null);
		assert.equal(store.getPersonalItem(item.id)!.nextRemindAt, null);
	});

	it("ack complete and snooze never throw when the item was hard-deleted", () => {
		const completeItem = armedItem({ name: "Vanished A" });
		scheduler.tick(new Date(FIRST_DUE));
		const completeRow = notifications
			.pullNotifications(null)
			.find((row) => row.personalItemId === completeItem.id)!;

		const snoozeItem = armedItem({ name: "Vanished B" });
		// Re-arm B after the fire so another due row exists in the same tick.
		assert.equal(scheduler.tick(new Date(FIRST_DUE)), 1);

		const snoozeRow = notifications
			.pullNotifications(null)
			.find((row) => row.personalItemId === snoozeItem.id)!;
		assert.ok(snoozeRow !== undefined);

		// Hard delete bypasses the store's ack-on-delete, leaving the rows open.
		waffleDb().prepare("DELETE FROM personal_items WHERE id = ?").run(completeItem.id);
		waffleDb().prepare("DELETE FROM personal_items WHERE id = ?").run(snoozeItem.id);

		const completed = notifications.ack({
			notificationId: completeRow.id,
			action: "complete",
			now: new Date(FIRST_DUE),
		});
		assert.notEqual(completed.ackedAt, null);

		const snoozed = notifications.ack({
			notificationId: snoozeRow.id,
			action: "snooze",
			at: "2027-03-08T02:00:00.000Z",
			now: new Date(FIRST_DUE),
		});
		assert.equal(snoozed.action, "snooze");
		assert.notEqual(snoozed.ackedAt, null);
	});
});

describe("schedule", () => {
	it("exposes a personal occurrence with the same identity and absolute copy", () => {
		const item = store.createPersonalItem({
			name: "Water plants",
			kind: "periodic",
			intervalDays: 3,
			remindHour: 9,
			now: NOW,
		});
		store.markPersonalDone(item.id, { at: NOW.toISOString(), now: NOW });

		const window = { from: "2027-03-01T00:00:00.000Z", to: "2027-03-06T00:00:00.000Z" };
		const occurrences = notifications.scheduleOccurrences(window);
		assert.equal(occurrences.length, 1);
		const occurrence = occurrences[0]!;
		assert.equal(occurrence.taskId, item.id);
		assert.equal(occurrence.reminderId, `personal:${item.id}`);
		assert.equal(occurrence.fireAt, THREE_DAYS_DUE);
		assert.equal(occurrence.id.length, 32);
		assert.deepEqual(occurrence.actions, ["complete", "snooze"]);
		assert.equal(occurrence.body, "Due Thu 4 Mar · every 3 days");
		assert.ok(!occurrence.body!.includes("today"));
		assert.ok(!occurrence.body!.includes("tomorrow"));

		const again = notifications.scheduleOccurrences(window);
		assert.deepEqual(
			again.map((row) => row.id),
			occurrences.map((row) => row.id),
			"ids are stable across pulls",
		);

		const outside = notifications.scheduleOccurrences({
			from: "2027-03-01T00:00:00.000Z",
			to: "2027-03-02T00:00:00.000Z",
		});
		assert.equal(outside.length, 0, "only inside the window");
	});

	it("the fired row carries exactly the schedule occurrence's identity", () => {
		const item = armedItem();
		const [occurrence] = notifications.scheduleOccurrences({
			from: "2027-03-08T00:00:00.000Z",
			to: "2027-03-09T00:00:00.000Z",
		});
		assert.ok(occurrence !== undefined);

		scheduler.tick(new Date(FIRST_DUE));
		const [row] = notifications.pullNotifications(null);
		assert.equal(row!.taskId, occurrence!.taskId);
		assert.equal(row!.reminderId, occurrence!.reminderId);
		assert.equal(row!.fireAt, occurrence!.fireAt);
		assert.equal(row!.personalItemId, item.id);
	});

	it("done before the due instant cancels the pending fire", () => {
		const item = armedItem();
		assert.equal(item.nextRemindAt, FIRST_DUE);

		// 10:00 KL on 5 March, three days before the 8 March due day.
		const doneBefore = new Date("2027-03-05T02:00:00.000Z");
		const done = store.markPersonalDone(item.id, { now: doneBefore });
		assert.equal(done.item.nextRemindAt, "2027-03-12T01:00:00.000Z");
		assert.deepEqual(
			store.personalDueIds(new Date(FIRST_DUE)),
			[],
			"the old due instant no longer fires",
		);
	});

	it("a fired or archived item disappears from the schedule and the due list", () => {		const item = armedItem();
		scheduler.tick(new Date(FIRST_DUE));
		assert.deepEqual(store.personalDueIds(new Date(FIRST_DUE)), []);
		assert.equal(
			notifications.scheduleOccurrences({
				from: "2027-03-07T00:00:00.000Z",
				to: "2027-03-09T00:00:00.000Z",
			}).length,
			0,
		);

		// Re-arm a cycle, then archive.
		store.markPersonalDone(item.id, { now: new Date(FIRST_DUE) });
		assert.equal(store.getPersonalItem(item.id)!.nextRemindAt, "2027-03-15T01:00:00.000Z");
		store.updatePersonalItem(item.id, { archived: true }, { now: new Date(FIRST_DUE) });
		assert.deepEqual(store.personalDueIds(new Date("2027-03-15T01:00:00.000Z")), []);
		assert.equal(
			notifications.scheduleOccurrences({
				from: "2027-03-14T00:00:00.000Z",
				to: "2027-03-16T00:00:00.000Z",
			}).length,
			0,
		);
	});

	it("elapsed, remind=false, never-logged and archived items never fire", () => {
		const elapsed = store.createPersonalItem({
			name: "Haircut",
			kind: "elapsed",
			intervalDays: 30,
			now: NOW,
		});
		store.markPersonalDone(elapsed.id, { at: NOW.toISOString(), now: NOW });

		const quiet = store.createPersonalItem({
			name: "Quiet",
			kind: "periodic",
			intervalDays: 7,
			remind: false,
			now: NOW,
		});
		store.markPersonalDone(quiet.id, { at: NOW.toISOString(), now: NOW });

		const never = store.createPersonalItem({
			name: "Never logged",
			kind: "periodic",
			intervalDays: 7,
			now: NOW,
		});

		const archived = createPeriodic({ name: "Archived" });
		store.markPersonalDone(archived.id, { at: NOW.toISOString(), now: NOW });
		store.updatePersonalItem(archived.id, { archived: true }, { now: NOW });

		assert.deepEqual(store.personalDueIds(new Date(FIRST_DUE)), []);
		assert.equal(scheduler.tick(new Date(FIRST_DUE)), 0);
		assert.equal(count("notifications"), 0);
		assert.equal(store.getPersonalItem(never.id)!.nextRemindAt, null);
	});
});

describe("quiet hours", () => {
	it("never defers a personal reminder — the hour is the owner's choice", () => {
		writeSettings({ waffle: { quietHours: { from: "08:00", to: "10:00" } } });
		const item = armedItem();
		assert.equal(scheduler.tick(new Date(FIRST_DUE)), 1, "fires at the remind hour");

		const [row] = notifications.pullNotifications(null);
		assert.equal(row!.fireAt, FIRST_DUE);
		assert.equal(row!.personalItemId, item.id);

		const occurrences = notifications.scheduleOccurrences({
			from: "2027-03-08T00:00:00.000Z",
			to: "2027-03-09T00:00:00.000Z",
		});
		assert.equal(occurrences.length, 0, "the fired item is no longer armed");
	});
});
