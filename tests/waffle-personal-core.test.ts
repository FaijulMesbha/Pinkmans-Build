/**
 * The Personal tracker's pure model: status copy, local-day math across the
 * Kuala Lumpur midnight, the due day and the reminder instant, and the
 * section builder. Clock and timezone are arguments; these dates are fixed
 * and independent of the wall clock.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	buildPersonalSections,
	daysBetweenDayKeys,
	intervalLabel,
	personalDueDay,
	personalRemindAt,
	personalReminderBody,
	personalScheduleBody,
	personalStatus,
} from "../src/core/waffle/personal.ts";
import type { PersonalItem } from "../src/core/waffle/types.ts";

function item(overrides: Partial<PersonalItem> = {}): PersonalItem {
	return {
		id: "i1",
		name: "Water plants",
		note: "",
		kind: "periodic",
		intervalDays: 7,
		remind: true,
		remindHour: 9,
		lastDoneAt: null,
		doneCount: 0,
		nextRemindAt: null,
		archivedAt: null,
		createdAt: "2027-01-01T00:00:00.000Z",
		updatedAt: "2027-01-01T00:00:00.000Z",
		...overrides,
	};
}

describe("daysBetweenDayKeys", () => {
	it("counts whole local days in both directions", () => {
		assert.equal(daysBetweenDayKeys("2027-03-01", "2027-03-08"), 7);
		assert.equal(daysBetweenDayKeys("2027-03-08", "2027-03-01"), -7);
		assert.equal(daysBetweenDayKeys("2027-03-01", "2027-03-01"), 0);
		assert.equal(daysBetweenDayKeys("2027-02-28", "2027-03-01"), 1);
		assert.equal(daysBetweenDayKeys("2027-12-31", "2028-01-01"), 1);
	});

	it("returns NaN for a malformed day key", () => {
		assert.ok(Number.isNaN(daysBetweenDayKeys("not-a-day", "2027-03-01")));
		assert.ok(Number.isNaN(daysBetweenDayKeys("2027-02-30", "2027-03-01")));
	});
});

describe("intervalLabel", () => {
	it("uses day/week words", () => {
		assert.equal(intervalLabel(1), "every day");
		assert.equal(intervalLabel(7), "every week");
		assert.equal(intervalLabel(14), "every 2 weeks");
		assert.equal(intervalLabel(21), "every 3 weeks");
		assert.equal(intervalLabel(3), "every 3 days");
		assert.equal(intervalLabel(10), "every 10 days");
	});
});

describe("personalDueDay", () => {
	it("shifts the local day of the last check-in by the interval", () => {
		// 2027-03-08T00:00Z is 08:00 on 8 March in Kuala Lumpur.
		const due = personalDueDay(item({ lastDoneAt: "2027-03-08T00:00:00.000Z" }));
		assert.equal(due, "2027-03-15");
	});

	it("is null for an elapsed item, no history, or an unusable timestamp", () => {
		assert.equal(personalDueDay(item({ kind: "elapsed" })), null);
		assert.equal(personalDueDay(item()), null);
		assert.equal(personalDueDay(item({ lastDoneAt: "not-a-date" })), null);
	});
});

describe("personalStatus — never logged", () => {
	it("states the truth for a periodic item and names its interval", () => {
		const status = personalStatus(item(), new Date("2027-03-15T00:00:00.000Z"));
		assert.deepEqual(status, {
			kind: "never",
			daysSince: null,
			daysUntil: null,
			dueDay: null,
			headline: "Not logged yet",
			detail: "Every week",
		});
	});

	it("has no detail for an elapsed item", () => {
		const status = personalStatus(item({ kind: "elapsed", intervalDays: null }), new Date("2027-03-15T00:00:00.000Z"));
		assert.equal(status.kind, "never");
		assert.equal(status.headline, "Not logged yet");
		assert.equal(status.detail, null);
	});

	it("treats an unusable timestamp like no history", () => {
		const status = personalStatus(item({ lastDoneAt: "yesterday-ish" }), new Date("2027-03-15T00:00:00.000Z"));
		assert.equal(status.kind, "never");
		assert.equal(status.daysSince, null);
	});
});

describe("personalStatus — elapsed", () => {
	it("crosses the Kuala Lumpur midnight (23:30 → 00:30 is one day)", () => {
		// 2026-11-04T15:30Z = 23:30 KL 4 Nov; now = 00:30 KL 5 Nov.
		const done = item({
			kind: "elapsed",
			intervalDays: null,
			lastDoneAt: "2026-11-04T15:30:00.000Z",
		});
		const status = personalStatus(done, new Date("2026-11-04T16:30:00.000Z"));
		assert.equal(status.kind, "elapsed");
		assert.equal(status.daysSince, 1);
		assert.equal(status.headline, "1 day ago");
		assert.equal(status.detail, null);
		assert.equal(status.dueDay, null);
		assert.equal(status.daysUntil, null);
	});

	it("says Done today, 1 day ago and N days ago", () => {
		const done = item({ kind: "elapsed", intervalDays: null });
		const now = new Date("2026-11-05T04:00:00.000Z"); // 12:00 KL 5 Nov
		assert.equal(
			personalStatus({ ...done, lastDoneAt: "2026-11-05T01:00:00.000Z" }, now).headline,
			"Done today",
		);
		assert.equal(
			personalStatus({ ...done, lastDoneAt: "2026-11-04T01:00:00.000Z" }, now).headline,
			"1 day ago",
		);
		assert.equal(
			personalStatus({ ...done, lastDoneAt: "2026-11-01T01:00:00.000Z" }, now).headline,
			"4 days ago",
		);
	});

	it("clamps a future check-in to Done today", () => {
		const status = personalStatus(
			item({ kind: "elapsed", intervalDays: null, lastDoneAt: "2027-03-10T00:00:00.000Z" }),
			new Date("2027-03-01T00:00:00.000Z"),
		);
		assert.equal(status.daysSince, 0);
		assert.equal(status.headline, "Done today");
	});
});

describe("personalStatus — periodic", () => {
	const now = new Date("2027-03-15T00:00:00.000Z"); // 08:00 KL 15 Mar

	it("Due today", () => {
		const status = personalStatus(item({ lastDoneAt: "2027-03-08T00:00:00.000Z" }), now);
		assert.equal(status.kind, "due");
		assert.equal(status.daysUntil, 0);
		assert.equal(status.daysSince, 7);
		assert.equal(status.dueDay, "2027-03-15");
		assert.equal(status.headline, "Due today");
		assert.equal(status.detail, "Last done 7 days ago · every week");
	});

	it("Due in N days / Due in 1 day", () => {
		const two = personalStatus(item({ lastDoneAt: "2027-03-10T00:00:00.000Z" }), now);
		assert.equal(two.kind, "upcoming");
		assert.equal(two.daysUntil, 2);
		assert.equal(two.headline, "Due in 2 days");
		const one = personalStatus(
			item({ lastDoneAt: "2027-03-09T00:00:00.000Z", intervalDays: 7 }),
			now,
		);
		assert.equal(one.daysUntil, 1);
		assert.equal(one.headline, "Due in 1 day");
	});

	it("N days overdue / 1 day overdue", () => {
		const status = personalStatus(item({ lastDoneAt: "2027-03-01T00:00:00.000Z" }), now);
		assert.equal(status.kind, "overdue");
		assert.equal(status.daysUntil, -7);
		assert.equal(status.headline, "7 days overdue");
		assert.equal(status.detail, "Last done 14 days ago · every week");
		const one = personalStatus(
			item({ lastDoneAt: "2027-03-07T00:00:00.000Z", intervalDays: 7 }),
			now,
		);
		assert.equal(one.daysUntil, -1);
		assert.equal(one.headline, "1 day overdue");
	});
});

describe("personalRemindAt", () => {
	it("is the due day at remindHour in the pinned zone", () => {
		const at = personalRemindAt(item({ lastDoneAt: "2027-03-08T00:00:00.000Z" }));
		assert.equal(at?.toISOString(), "2027-03-15T01:00:00.000Z");
	});

	it("is null when reminders are off, the item is elapsed or archived", () => {
		const history = { lastDoneAt: "2027-03-08T00:00:00.000Z" };
		assert.equal(personalRemindAt(item({ ...history, remind: false })), null);
		assert.equal(personalRemindAt(item({ ...history, kind: "elapsed", intervalDays: null })), null);
		assert.equal(personalRemindAt(item({ ...history, archivedAt: "2027-03-09T00:00:00.000Z" })), null);
		assert.equal(personalRemindAt(item()), null);
	});
});

describe("reminder copy", () => {
	it("status at fire time, one line", () => {
		const now = new Date("2027-03-15T00:00:00.000Z");
		assert.equal(
			personalReminderBody(item({ lastDoneAt: "2027-03-08T00:00:00.000Z" }), now),
			"Due today · last done 7 days ago",
		);
		assert.equal(
			personalReminderBody(item({ lastDoneAt: "2027-03-01T00:00:00.000Z" }), now),
			"7 days overdue · last done 14 days ago",
		);
	});

	it("the schedule body is absolute, never today/tomorrow", () => {
		// 6 Nov 2026 is a Friday.
		assert.equal(
			personalScheduleBody(item({ intervalDays: 7 }), "2026-11-06"),
			"Due Fri 6 Nov · every week",
		);
		assert.equal(
			personalScheduleBody(item({ intervalDays: 14 }), "2026-11-06"),
			"Due Fri 6 Nov · every 2 weeks",
		);
	});
});

describe("buildPersonalSections", () => {
	it("groups due/upcoming/tracking and sorts each", () => {
		const now = new Date("2027-03-15T00:00:00.000Z");
		const items: PersonalItem[] = [
			item({ id: "overdue", name: "Zebra", lastDoneAt: "2027-03-01T00:00:00.000Z" }),
			item({ id: "today", name: "Apple", lastDoneAt: "2027-03-08T00:00:00.000Z" }),
			item({ id: "soon", name: "Beta", lastDoneAt: "2027-03-10T00:00:00.000Z" }),
			item({ id: "later", name: "Alpha", lastDoneAt: "2027-03-12T00:00:00.000Z" }),
			item({
				id: "elapsed",
				name: "Elapsed",
				kind: "elapsed",
				intervalDays: null,
				lastDoneAt: "2027-03-10T00:00:00.000Z",
			}),
			item({ id: "fresh", name: "Fresh" }),
			item({
				id: "archived",
				name: "Archived",
				lastDoneAt: "2027-03-01T00:00:00.000Z",
				archivedAt: "2027-03-02T00:00:00.000Z",
			}),
		];

		const sections = buildPersonalSections(items, now);
		assert.deepEqual(
			sections.due.map((row) => row.item.id),
			["overdue", "today"],
		);
		assert.deepEqual(
			sections.upcoming.map((row) => row.item.id),
			["soon", "later"],
		);
		assert.deepEqual(
			sections.tracking.map((row) => row.item.id),
			["elapsed", "fresh"],
		);
		assert.equal(sections.dueCount, 2);
	});

	it("orders never-logged tracking items by name, not by NaN", () => {
		const now = new Date("2027-03-15T00:00:00.000Z");
		const items: PersonalItem[] = [
			item({ id: "beta", name: "Beta", kind: "elapsed", intervalDays: null }),
			item({ id: "alpha", name: "Alpha", kind: "elapsed", intervalDays: null }),
			item({
				id: "logged",
				name: "Logged",
				kind: "elapsed",
				intervalDays: null,
				lastDoneAt: "2027-03-10T00:00:00.000Z",
			}),
		];
		const sections = buildPersonalSections(items, now);
		assert.deepEqual(
			sections.tracking.map((row) => row.item.id),
			["logged", "alpha", "beta"],
		);
	});
});
