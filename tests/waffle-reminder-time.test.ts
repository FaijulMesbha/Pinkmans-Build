import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { nextFire } from "../src/core/waffle/reminder-time.ts";
import type { Reminder, Task } from "../src/core/waffle/types.ts";

// Task 04.4 — one function for "when does this reminder fire next".
// Everything is injected: `after` and a timezone, never the host clock.

const TZ = "Asia/Kuala_Lumpur";

function reminder(overrides: Partial<Reminder> = {}): Reminder {
	return {
		id: "rem_1",
		taskId: "tsk_1",
		kind: "absolute",
		triggerAt: null,
		offsetMin: null,
		rrule: null,
		rruleDtstart: null,
		placeLabel: null,
		latitude: null,
		longitude: null,
		radiusM: null,
		enabled: true,
		nextFireAt: null,
		nextFireOccurrence: null,
		snoozedUntil: null,
		lastFiredAt: null,
		fireCount: 0,
		createdAt: "2026-11-01T00:00:00.000Z",
		updatedAt: "2026-11-01T00:00:00.000Z",
		...overrides,
	};
}

function task(overrides: Partial<Task> = {}): Task {
	return {
		id: "tsk_1",
		projectId: null,
		sectionId: null,
		parentId: null,
		entryId: null,
		title: "water the plants",
		notes: "",
		dueAt: null,
		dueHasTime: false,
		dueTimezone: null,
		deadlineAt: null,
		durationMin: null,
		priority: 4,
		recurrenceRule: null,
		recurrenceMode: null,
		recurrenceDtstart: null,
		completedAt: null,
		completedCount: 0,
		uncompletable: false,
		orderKey: "a0",
		createdAt: "2026-11-01T00:00:00.000Z",
		updatedAt: "2026-11-01T00:00:00.000Z",
		archivedAt: null,
		meta: {},
		...overrides,
	};
}

function fire(r: Reminder, t: Task | null, after: string): string | null {
	const result = nextFire(r, t, new Date(after), TZ);
	return result === null ? null : result.toISOString();
}

describe("nextFire — absolute", () => {
	it("returns the trigger instant", () => {
		const row = reminder({ kind: "absolute", triggerAt: "2026-11-05T01:00:00.000Z" });
		assert.equal(fire(row, null, "2026-11-04T00:00:00.000Z"), "2026-11-05T01:00:00.000Z");
	});

	it("returns the trigger even after it passed, so the scheduler can catch up", () => {
		const row = reminder({ kind: "absolute", triggerAt: "2026-11-05T01:00:00.000Z" });
		assert.equal(fire(row, null, "2026-11-06T00:00:00.000Z"), "2026-11-05T01:00:00.000Z");
	});

	it("returns null without a trigger", () => {
		assert.equal(fire(reminder({ kind: "absolute" }), null, "2026-11-04T00:00:00.000Z"), null);
	});

	it("accepts a local date trigger as local midnight", () => {
		const row = reminder({ kind: "absolute", triggerAt: "2026-11-05" });
		assert.equal(fire(row, null, "2026-11-04T00:00:00.000Z"), "2026-11-04T16:00:00.000Z");
	});
});

describe("nextFire — relative", () => {
	it("is due minus the offset", () => {
		const row = reminder({ kind: "relative", offsetMin: 30 });
		const due = task({ dueAt: "2026-11-05T09:00:00.000Z", dueHasTime: true });
		assert.equal(fire(row, due, "2026-11-04T00:00:00.000Z"), "2026-11-05T08:30:00.000Z");
	});

	it("is null when the task has no due time", () => {
		const row = reminder({ kind: "relative", offsetMin: 30 });
		assert.equal(fire(row, task(), "2026-11-04T00:00:00.000Z"), null);
		assert.equal(fire(row, null, "2026-11-04T00:00:00.000Z"), null);
	});

	it("treats a missing offset as zero", () => {
		const row = reminder({ kind: "relative" });
		const due = task({ dueAt: "2026-11-05T09:00:00.000Z", dueHasTime: true });
		assert.equal(fire(row, due, "2026-11-04T00:00:00.000Z"), "2026-11-05T09:00:00.000Z");
	});
});

describe("nextFire — all-day task", () => {
	it("fires an automatic relative reminder at 09:00 local on the due date, not 23:30 the day before", () => {
		// Due Thursday 5 November 2026, all day. 00:00 local − 30 min would be
		// Wednesday 23:30; the owner's rule is 09:00 on the due date.
		const row = reminder({ kind: "relative", offsetMin: 30 });
		const due = task({ dueAt: "2026-11-04T16:00:00.000Z", dueHasTime: false });
		assert.equal(fire(row, due, "2026-11-01T00:00:00.000Z"), "2026-11-05T01:00:00.000Z");
	});
});

describe("nextFire — recurring", () => {
	it("expands the reminder's own rule strictly after `after`", () => {
		const row = reminder({
			kind: "recurring",
			rrule: "FREQ=DAILY",
			rruleDtstart: "2026-11-04T01:00:00.000Z", // 09:00 local
		});
		assert.equal(fire(row, null, "2026-11-04T02:00:00.000Z"), "2026-11-05T01:00:00.000Z");
	});

	it("skips an occurrence equal to `after`", () => {
		const row = reminder({
			kind: "recurring",
			rrule: "FREQ=DAILY",
			rruleDtstart: "2026-11-04T01:00:00.000Z",
		});
		assert.equal(fire(row, null, "2026-11-04T01:00:00.000Z"), "2026-11-05T01:00:00.000Z");
	});

	it("honours the rule's UNTIL and returns null once exhausted", () => {
		const row = reminder({
			kind: "recurring",
			rrule: "FREQ=DAILY;UNTIL=20261105",
			rruleDtstart: "2026-11-04T01:00:00.000Z",
		});
		assert.equal(fire(row, null, "2026-11-05T02:00:00.000Z"), null);
	});

	it("is null without a rule", () => {
		assert.equal(fire(reminder({ kind: "recurring" }), null, "2026-11-04T00:00:00.000Z"), null);
	});
});

describe("nextFire — precedence and guards", () => {
	it("returns null for location reminders on the host", () => {
		const row = reminder({
			kind: "location",
			placeLabel: "Home",
			latitude: 3.1,
			longitude: 101.6,
			radiusM: 150,
		});
		assert.equal(fire(row, task(), "2026-11-04T00:00:00.000Z"), null);
	});

	it("a future snooze wins over the absolute trigger", () => {
		const row = reminder({
			kind: "absolute",
			triggerAt: "2026-11-05T01:00:00.000Z",
			snoozedUntil: "2026-11-05T01:10:00.000Z",
		});
		assert.equal(fire(row, null, "2026-11-05T01:02:00.000Z"), "2026-11-05T01:10:00.000Z");
	});

	it("a future snooze wins over a relative reminder too", () => {
		const row = reminder({
			kind: "relative",
			offsetMin: 30,
			snoozedUntil: "2026-11-05T02:00:00.000Z",
		});
		const due = task({ dueAt: "2026-11-05T09:00:00.000Z", dueHasTime: true });
		assert.equal(fire(row, due, "2026-11-05T01:00:00.000Z"), "2026-11-05T02:00:00.000Z");
	});

	it("ignores a snooze that is already in the past", () => {
		const row = reminder({
			kind: "absolute",
			triggerAt: "2026-11-05T01:00:00.000Z",
			snoozedUntil: "2026-11-05T00:30:00.000Z",
		});
		assert.equal(fire(row, null, "2026-11-05T00:45:00.000Z"), "2026-11-05T01:00:00.000Z");
	});

	it("is null when the reminder is disabled", () => {
		const row = reminder({
			enabled: false,
			kind: "absolute",
			triggerAt: "2026-11-05T01:00:00.000Z",
			snoozedUntil: "2026-11-05T01:10:00.000Z",
		});
		assert.equal(fire(row, null, "2026-11-05T00:00:00.000Z"), null);
	});

	it("is null for a malformed stored time instead of throwing", () => {
		assert.equal(fire(reminder({ kind: "absolute", triggerAt: "next friday" }), null, "2026-11-04T00:00:00.000Z"), null);
		assert.equal(
			fire(
				reminder({ kind: "recurring", rrule: "FREQ=SECONDLY", rruleDtstart: "2026-11-04T01:00:00.000Z" }),
				null,
				"2026-11-04T00:00:00.000Z",
			),
			null,
		);
	});
});
