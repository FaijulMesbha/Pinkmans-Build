/**
 * The Personal tracker's store: validation, check-in events and the
 * `last_done_at` MAX restore, the denormalised reminder cache, archive
 * semantics (stale phone alarms acked), activity and exactly one
 * `waffle-changed` per real write. Hermetic: LH_DATA_DIR before the first
 * import, fresh database per test.
 *
 * Dates are fixed in the future (2027) and expected values are derived.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-personal-store-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { subscribe } = await import("../src/core/events.ts");
const { personalDueDay } = await import("../src/core/waffle/personal.ts");
const { pullNotifications } = await import("../src/server/waffle/notifications.ts");
const store = await import("../src/server/waffle/personal.ts");
const { WaffleNotFoundError, WaffleValidationError } = await import(
	"../src/server/waffle/entries.ts"
);

const NOW = new Date("2027-03-01T02:00:00.000Z"); // 10:00 KL, 1 March 2027
const SAME_DAY_LATER = "2027-03-01T10:00:00.000Z"; // 18:00 KL, still 1 March
const LATER_DAY = "2027-03-05T02:00:00.000Z"; // 10:00 KL, 5 March
/** 1 March + 7 days, 09:00 KL. */
const FIRST_DUE = "2027-03-08T01:00:00.000Z";
/** 5 March + 7 days, 09:00 KL. */
const SECOND_DUE = "2027-03-12T01:00:00.000Z";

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

function count(table: "personal_items" | "personal_events" | "activity" | "notifications"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

function activityKinds(): string[] {
	return (
		waffleDb().prepare("SELECT kind FROM activity ORDER BY rowid").all() as unknown as {
			kind: string;
		}[]
	).map((row) => row.kind);
}

function listen(): { events: ServerEvent[]; off: () => void } {
	const events: ServerEvent[] = [];
	const off = subscribe((event) => events.push(event));
	return { events, off };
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

describe("createPersonalItem — validation and defaults", () => {
	it("rejects an empty name and an over-long one", () => {
		assert.throws(
			() => store.createPersonalItem({ name: "   ", kind: "elapsed", now: NOW }),
			WaffleValidationError,
		);
		assert.throws(
			() => store.createPersonalItem({ name: "x".repeat(201), kind: "elapsed", now: NOW }),
			WaffleValidationError,
		);
	});

	it("rejects a bad kind and a periodic item without a valid interval", () => {
		assert.throws(
			() =>
				store.createPersonalItem({
					name: "x",
					kind: "weekly" as never,
					now: NOW,
				}),
			WaffleValidationError,
		);
		assert.throws(
			() => store.createPersonalItem({ name: "x", kind: "periodic", now: NOW }),
			WaffleValidationError,
		);
		for (const intervalDays of [0, 3651, 1.5]) {
			assert.throws(
				() =>
					store.createPersonalItem({ name: "x", kind: "periodic", intervalDays, now: NOW }),
				WaffleValidationError,
			);
		}
	});

	it("rejects a bad reminder hour and an over-long note", () => {
		for (const remindHour of [-1, 24, 9.5]) {
			assert.throws(
				() => createPeriodic({ remindHour }),
				WaffleValidationError,
			);
		}
		assert.throws(
			() => store.createPersonalItem({ name: "x", kind: "elapsed", note: "n".repeat(2001), now: NOW }),
			WaffleValidationError,
		);
	});

	it("defaults reminders on for periodic and off for elapsed", () => {
		const periodic = createPeriodic();
		assert.equal(periodic.remind, true);
		assert.equal(periodic.remindHour, 9);
		assert.equal(periodic.intervalDays, 7);
		assert.equal(periodic.nextRemindAt, null, "no history yet");
		assert.equal(periodic.doneCount, 0);

		const elapsed = store.createPersonalItem({
			name: "Haircut",
			kind: "elapsed",
			intervalDays: 30,
			now: NOW,
		});
		assert.equal(elapsed.remind, false);
		assert.equal(elapsed.intervalDays, null, "elapsed forces the interval to null");
		assert.equal(elapsed.nextRemindAt, null);
	});
});

describe("markPersonalDone and undo", () => {
	it("appends an event, sets lastDoneAt and arms the due-day reminder", () => {
		const item = createPeriodic();
		const { item: after, event } = store.markPersonalDone(item.id, { now: NOW });

		assert.equal(after.lastDoneAt, NOW.toISOString());
		assert.equal(after.doneCount, 1);
		assert.equal(after.nextRemindAt, FIRST_DUE);
		assert.equal(event.itemId, item.id);
		assert.equal(event.doneAt, NOW.toISOString());
		assert.equal(event.note, null);
		assert.equal(count("personal_events"), 1);
	});

	it("keeps the due day when checked in twice on the same local day", () => {
		const item = createPeriodic();
		store.markPersonalDone(item.id, { now: NOW });
		const { item: second } = store.markPersonalDone(item.id, { now: new Date(SAME_DAY_LATER) });
		assert.equal(second.doneCount, 2);
		assert.equal(second.lastDoneAt, SAME_DAY_LATER);
		assert.equal(second.nextRemindAt, FIRST_DUE, "the due day did not move");
	});

	it("undo restores the previous lastDoneAt and re-arms", () => {
		const item = createPeriodic();
		store.markPersonalDone(item.id, { now: NOW });
		const second = store.markPersonalDone(item.id, { now: new Date(LATER_DAY) });
		assert.equal(second.item.nextRemindAt, SECOND_DUE);

		const restored = store.deletePersonalEvent(second.event.id, { now: new Date(LATER_DAY) });
		assert.equal(restored.lastDoneAt, NOW.toISOString());
		assert.equal(restored.doneCount, 1);
		assert.equal(restored.nextRemindAt, FIRST_DUE);
	});

	it("undo of the only event clears the history and disarms", () => {
		const item = createPeriodic();
		const { event } = store.markPersonalDone(item.id, { now: NOW });
		const restored = store.deletePersonalEvent(event.id, { now: NOW });
		assert.equal(restored.lastDoneAt, null);
		assert.equal(restored.doneCount, 0);
		assert.equal(restored.nextRemindAt, null);
	});

	it("404s on an unknown event", () => {
		assert.throws(() => store.deletePersonalEvent("missing", { now: NOW }), WaffleNotFoundError);
	});

	it("rejects a malformed at instant", () => {
		const item = createPeriodic();
		assert.throws(
			() => store.markPersonalDone(item.id, { at: "not-an-instant", now: NOW }),
			WaffleValidationError,
		);
	});

	it("a check-in supersedes a pending personal alert", () => {
		const item = createPeriodic();
		waffleDb()
			.prepare(
				"INSERT INTO notifications (id, device_id, title, body, fire_at, personal_item_id) VALUES (?, ?, ?, ?, ?, ?)",
			)
			.run("n-pending", null, "Water plants", "Due today", FIRST_DUE, item.id);
		assert.equal(pullNotifications(null).length, 1, "the alert is waiting in the outbox");

		store.markPersonalDone(item.id, { now: NOW });

		const row = waffleDb()
			.prepare("SELECT acked_at, action FROM notifications WHERE id = 'n-pending'")
			.get() as { acked_at: string | null; action: string | null };
		assert.notEqual(row.acked_at, null);
		assert.equal(row.action, "dismiss");
		assert.deepEqual(pullNotifications(null), [], "the stale phone alert is gone");
	});

	it("an idempotent done replay writes nothing and emits once", () => {
		const item = createPeriodic();
		const { events, off } = listen();
		try {
			const first = store.markPersonalDone(item.id, { now: NOW, idempotencyKey: "done-1" });
			const replay = store.markPersonalDone(item.id, { now: NOW, idempotencyKey: "done-1" });
			assert.deepEqual(replay, first);
			assert.equal(count("personal_events"), 1);
			assert.equal(activityKinds().filter((kind) => kind === "personal.done").length, 1);
			assert.equal(events.length, 1);
		} finally {
			off();
		}
	});

	it("an idempotent done replay survives a later now when at is omitted", () => {
		const item = createPeriodic();
		const { events, off } = listen();
		try {
			const first = store.markPersonalDone(item.id, { now: NOW, idempotencyKey: "done-retry" });
			// A retry 30 s later derives a different instant; the fingerprint
			// must hash the request (no `at`), not that derived instant.
			const retry = store.markPersonalDone(item.id, {
				now: new Date(NOW.getTime() + 30_000),
				idempotencyKey: "done-retry",
			});
			assert.deepEqual(retry, first);
			assert.equal(count("personal_events"), 1);
			assert.equal(events.length, 1);
		} finally {
			off();
		}
	});
});

describe("updatePersonalItem and archive", () => {
	it("a rename does not re-arm", () => {
		const item = createPeriodic();
		const done = store.markPersonalDone(item.id, { now: NOW }).item;
		const renamed = store.updatePersonalItem(item.id, { name: "Plant care" }, { now: NOW });
		assert.equal(renamed.name, "Plant care");
		assert.equal(renamed.nextRemindAt, done.nextRemindAt);
	});

	it("archiving clears the cache and acks unacked personal notifications", () => {
		const item = createPeriodic();
		const done = store.markPersonalDone(item.id, { now: NOW }).item;
		assert.equal(done.nextRemindAt, FIRST_DUE);

		waffleDb()
			.prepare(
				"INSERT INTO notifications (id, device_id, title, body, fire_at, personal_item_id) VALUES (?, ?, ?, ?, ?, ?)",
			)
			.run("n1", null, "Water plants", "Due in 7 days", FIRST_DUE, item.id);

		const archived = store.updatePersonalItem(item.id, { archived: true }, { now: NOW });
		assert.notEqual(archived.archivedAt, null);
		assert.equal(archived.nextRemindAt, null);
		const notification = waffleDb()
			.prepare("SELECT acked_at, action FROM notifications WHERE id = 'n1'")
			.get() as { acked_at: string | null; action: string | null };
		assert.notEqual(notification.acked_at, null);
		assert.equal(notification.action, "dismiss");

		const restored = store.updatePersonalItem(item.id, { archived: false }, { now: NOW });
		assert.equal(restored.archivedAt, null);
		assert.equal(restored.nextRemindAt, FIRST_DUE, "unarchive re-arms the cycle");
	});

	it("unarchive before a fire re-arms the next cycle", () => {
		const item = createPeriodic();
		store.markPersonalDone(item.id, { now: NOW });
		store.updatePersonalItem(item.id, { archived: true }, { now: NOW });
		const restored = store.updatePersonalItem(item.id, { archived: false }, { now: NOW });
		assert.equal(restored.nextRemindAt, FIRST_DUE);
	});

	it("unarchive after a fire does not re-announce the same cycle", () => {
		const item = createPeriodic();
		const done = store.markPersonalDone(item.id, { now: NOW }).item;
		const dueDay = personalDueDay(done);
		assert.equal(dueDay, "2027-03-08");
		// Simulate the scheduler firing: the cache is cleared and the cycle is
		// recorded as already announced.
		waffleDb()
			.prepare(
				"UPDATE personal_items SET next_remind_at = NULL, last_reminded_for = ? WHERE id = ?",
			)
			.run(dueDay, item.id);
		store.updatePersonalItem(item.id, { archived: true }, { now: NOW });
		const restored = store.updatePersonalItem(item.id, { archived: false }, { now: NOW });
		assert.equal(restored.nextRemindAt, null);
	});

	it("delete removes the item, its events and acks pending notifications", () => {
		const item = createPeriodic();
		store.markPersonalDone(item.id, { now: NOW });
		waffleDb()
			.prepare(
				"INSERT INTO notifications (id, device_id, title, body, fire_at, personal_item_id) VALUES (?, ?, ?, ?, ?, ?)",
			)
			.run("n2", null, "Water plants", "Due", FIRST_DUE, item.id);

		store.deletePersonalItem(item.id, { now: NOW });
		assert.equal(store.getPersonalItem(item.id), null);
		assert.equal(count("personal_events"), 0);
		const notification = waffleDb()
			.prepare("SELECT acked_at FROM notifications WHERE id = 'n2'")
			.get() as { acked_at: string | null };
		assert.notEqual(notification.acked_at, null);
	});

	it("writes one activity row per mutation", () => {
		const item = createPeriodic();
		const done = store.markPersonalDone(item.id, { now: NOW });
		store.updatePersonalItem(item.id, { note: "west window" }, { now: NOW });
		store.deletePersonalEvent(done.event.id, { now: NOW });
		store.deletePersonalItem(item.id, { now: NOW });
		assert.deepEqual(activityKinds(), [
			"personal.created",
			"personal.done",
			"personal.updated",
			"personal.undo",
			"personal.deleted",
		]);
	});

	it("emits exactly one waffle-changed per real write and none on replay", () => {
		const { events, off } = listen();
		try {
			const created = store.createPersonalItem({
				name: "Water plants",
				kind: "periodic",
				intervalDays: 7,
				now: NOW,
				idempotencyKey: "create-1",
			});
			store.createPersonalItem({
				name: "Water plants",
				kind: "periodic",
				intervalDays: 7,
				now: NOW,
				idempotencyKey: "create-1",
			});
			assert.equal(events.length, 1, "the replay emitted nothing");

			store.updatePersonalItem(created.id, { note: "n" }, { now: NOW, idempotencyKey: "u1" });
			assert.equal(events.length, 2);

			const done = store.markPersonalDone(created.id, { now: NOW, idempotencyKey: "d1" });
			store.markPersonalDone(created.id, { now: NOW, idempotencyKey: "d1" });
			assert.equal(events.length, 3, "the done replay emitted nothing");

			store.deletePersonalEvent(done.event.id, { now: NOW });
			assert.equal(events.length, 4);

			store.deletePersonalItem(created.id, { now: NOW });
			assert.equal(events.length, 5);
			assert.ok(events.every((event) => event.type === "waffle-changed"));
		} finally {
			off();
		}
	});
});

describe("the last_reminded_for guard", () => {
	it("an edit after a fire does not re-arm the same cycle", () => {
		const item = createPeriodic();
		const done = store.markPersonalDone(item.id, { now: NOW }).item;
		const dueDay = personalDueDay(done);
		assert.equal(dueDay, "2027-03-08");
		waffleDb()
			.prepare("UPDATE personal_items SET last_reminded_for = ? WHERE id = ?")
			.run(dueDay, item.id);

		const edited = store.updatePersonalItem(item.id, { remindHour: 10 }, { now: NOW });
		assert.equal(edited.nextRemindAt, null, "the cycle already announced");
	});
});

describe("personalDueIds", () => {
	it("returns active periodic reminders at or before now, soonest first", () => {
		const item = store.createPersonalItem({
			name: "Daily",
			kind: "periodic",
			intervalDays: 1,
			now: NOW,
		});
		store.markPersonalDone(item.id, { now: NOW });
		// 1 March + 1 day, 09:00 KL.
		const due = "2027-03-02T01:00:00.000Z";

		assert.deepEqual(store.personalDueIds(new Date("2027-03-01T12:00:00.000Z")), []);
		assert.deepEqual(store.personalDueIds(new Date(due)), [item.id]);
		assert.deepEqual(store.personalDueIds(new Date("2027-03-03T00:00:00.000Z")), [item.id]);

		const quiet = store.createPersonalItem({
			name: "Quiet",
			kind: "periodic",
			intervalDays: 1,
			remind: false,
			now: NOW,
		});
		store.markPersonalDone(quiet.id, { now: NOW });
		const archived = store.createPersonalItem({
			name: "Archived",
			kind: "periodic",
			intervalDays: 1,
			now: NOW,
		});
		store.markPersonalDone(archived.id, { now: NOW });
		store.updatePersonalItem(archived.id, { archived: true }, { now: NOW });

		assert.deepEqual(store.personalDueIds(new Date("2027-03-03T00:00:00.000Z")), [item.id]);
	});
});
