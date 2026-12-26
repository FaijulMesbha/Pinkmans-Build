import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { nextOccurrence, occurrences } from "../src/core/waffle/recurrence.ts";

// Tasks 04.2 and 04.3 — the expander. Every expected value is written as the
// UTC instant, so a host set to another zone cannot make these pass by luck.

const TZ = "Asia/Kuala_Lumpur";

function opts(dtstart: string) {
	return { dtstart, timeZone: TZ };
}

function next(
	rule: string,
	after: string,
	dtstart: string,
	mode: "fixed" | "completion" = "fixed",
	completedAt?: string,
): string | null {
	const at = new Date(after);
	const result = nextOccurrence(rule, mode, at, {
		...opts(dtstart),
		...(completedAt === undefined ? {} : { completedAt: new Date(completedAt) }),
	});
	return result === null ? null : result.toISOString();
}

function between(rule: string, from: string, to: string, dtstart: string, limit?: number): string[] {
	const list = occurrences(rule, new Date(from), new Date(to), {
		...opts(dtstart),
		...(limit === undefined ? {} : { limit }),
	});
	return list.map((instant) => instant.toISOString());
}

describe("nextOccurrence — strictly after", () => {
	it("skips an occurrence equal to `after`", () => {
		assert.equal(
			next("FREQ=DAILY", "2026-11-05T09:00:00+08:00", "2026-11-04T09:00:00+08:00"),
			"2026-11-06T01:00:00.000Z",
		);
	});

	it("returns the occurrence strictly later on another day", () => {
		assert.equal(
			next("FREQ=DAILY", "2026-11-05T23:00:00+08:00", "2026-11-04T09:00:00+08:00"),
			"2026-11-06T01:00:00.000Z",
		);
	});

	it("keeps the anchor's local time of day, reading it in the context zone", () => {
		// 01:00Z is 09:00 in Kuala Lumpur: the daily occurrence stays at 09:00 local.
		assert.equal(
			next("FREQ=DAILY", "2026-11-04T01:00:00.000Z", "2026-11-04T01:00:00.000Z"),
			"2026-11-05T01:00:00.000Z",
		);
	});

	it("accepts a local date as DTSTART (local midnight)", () => {
		assert.equal(next("FREQ=DAILY", "2026-11-04T12:00:00+08:00", "2026-11-04"), "2026-11-04T16:00:00.000Z");
	});
});

describe("nextOccurrence — monthly on the 31st", () => {
	const DTSTART = "2026-01-31T09:00:00+08:00";

	it("clamps to the short month and returns to the anchor day", () => {
		assert.equal(next("FREQ=MONTHLY", "2026-01-31T09:00:00+08:00", DTSTART), "2026-02-28T01:00:00.000Z");
		assert.equal(next("FREQ=MONTHLY", "2026-02-28T09:00:00+08:00", DTSTART), "2026-03-31T01:00:00.000Z");
		assert.equal(next("FREQ=MONTHLY", "2026-03-31T09:00:00+08:00", DTSTART), "2026-04-30T01:00:00.000Z");
		assert.equal(next("FREQ=MONTHLY", "2026-04-30T09:00:00+08:00", DTSTART), "2026-05-31T01:00:00.000Z");
	});

	it("never drifts to the 28th forever", () => {
		assert.deepEqual(between("FREQ=MONTHLY", "2026-01-01T00:00:00+08:00", "2026-05-31T23:59:00+08:00", DTSTART), [
			"2026-01-31T01:00:00.000Z",
			"2026-02-28T01:00:00.000Z",
			"2026-03-31T01:00:00.000Z",
			"2026-04-30T01:00:00.000Z",
			"2026-05-31T01:00:00.000Z",
		]);
	});

	it("clamps to 29 February in a leap year", () => {
		assert.equal(
			next("FREQ=MONTHLY", "2028-01-31T09:00:00+08:00", "2028-01-31T09:00:00+08:00"),
			"2028-02-29T01:00:00.000Z",
		);
	});
});

describe("nextOccurrence — yearly", () => {
	it("runs on 29 February only in leap years", () => {
		const DTSTART = "2024-02-29T00:00:00+08:00";
		assert.equal(next("FREQ=YEARLY", "2024-02-29T00:00:00+08:00", DTSTART), "2028-02-28T16:00:00.000Z");
		assert.deepEqual(between("FREQ=YEARLY", "2024-01-01T00:00:00+08:00", "2033-01-01T00:00:00+08:00", DTSTART), [
			"2024-02-28T16:00:00.000Z",
			"2028-02-28T16:00:00.000Z",
			"2032-02-28T16:00:00.000Z",
		]);
	});

	it("does not clamp a yearly anchor day that a year lacks (29 Feb only)", () => {
		// A 29 February anchor is skipped, not moved to 28 February.
		assert.equal(next("FREQ=YEARLY", "2025-02-28T00:00:00+08:00", "2024-02-29T00:00:00+08:00"), "2028-02-28T16:00:00.000Z");
	});
});

describe("nextOccurrence — BYDAY", () => {
	it("+1MO is the first Monday of the month", () => {
		const DTSTART = "2026-11-18T09:00:00+08:00";
		assert.equal(next("FREQ=MONTHLY;BYDAY=+1MO", DTSTART, DTSTART), "2026-12-07T01:00:00.000Z");
		assert.equal(
			next("FREQ=MONTHLY;BYDAY=+1MO", "2026-12-07T09:00:00+08:00", DTSTART),
			"2027-01-04T01:00:00.000Z",
		);
	});

	it("-1FR is the last Friday of the month", () => {
		const DTSTART = "2026-11-01T09:00:00+08:00";
		assert.deepEqual(between("FREQ=MONTHLY;BYDAY=-1FR", "2026-11-01T00:00:00+08:00", "2027-01-31T23:59:00+08:00", DTSTART), [
			"2026-11-27T01:00:00.000Z",
			"2026-12-25T01:00:00.000Z",
			"2027-01-29T01:00:00.000Z",
		]);
	});

	it("2TU is the second Tuesday of the month", () => {
		const DTSTART = "2026-11-01T09:00:00+08:00";
		assert.equal(next("FREQ=MONTHLY;BYDAY=2TU", DTSTART, DTSTART), "2026-11-10T01:00:00.000Z");
	});

	it("BYMONTHDAY=-1 is the last day of the month", () => {
		const DTSTART = "2026-11-01T09:00:00+08:00";
		assert.deepEqual(between("FREQ=MONTHLY;BYMONTHDAY=-1", "2026-11-01T00:00:00+08:00", "2027-01-31T23:59:00+08:00", DTSTART), [
			"2026-11-30T01:00:00.000Z",
			"2026-12-31T01:00:00.000Z",
			"2027-01-31T01:00:00.000Z",
		]);
	});
});

describe("nextOccurrence — weeks", () => {
	it("orders BYDAY=MO,WE,FR within a Monday-started week", () => {
		const DTSTART = "2026-11-04T09:00:00+08:00"; // a Wednesday
		assert.deepEqual(between("FREQ=WEEKLY;BYDAY=MO,WE,FR", "2026-11-01T00:00:00+08:00", "2026-11-12T23:59:00+08:00", DTSTART), [
			"2026-11-04T01:00:00.000Z", // Wed 4
			"2026-11-06T01:00:00.000Z", // Fri 6
			"2026-11-09T01:00:00.000Z", // Mon 9
			"2026-11-11T01:00:00.000Z", // Wed 11
		]);
		assert.equal(
			next("FREQ=WEEKLY;BYDAY=MO,WE,FR", "2026-11-06T09:00:00+08:00", DTSTART),
			"2026-11-09T01:00:00.000Z",
		);
	});

	it("an interval-3 weekly rule steps three weeks at a time", () => {
		const DTSTART = "2026-11-04T09:00:00+08:00";
		assert.equal(next("FREQ=WEEKLY;INTERVAL=3", DTSTART, DTSTART), "2026-11-25T01:00:00.000Z");
		assert.equal(
			next("FREQ=WEEKLY;INTERVAL=3", "2026-11-25T09:00:00+08:00", DTSTART),
			"2026-12-16T01:00:00.000Z",
		);
	});
});

describe("nextOccurrence — COUNT and UNTIL", () => {
	it("stops after COUNT occurrences from DTSTART", () => {
		const DTSTART = "2026-11-04T09:00:00+08:00";
		assert.deepEqual(between("FREQ=DAILY;COUNT=3", "2026-11-01T00:00:00+08:00", "2026-11-30T23:59:00+08:00", DTSTART), [
			"2026-11-04T01:00:00.000Z",
			"2026-11-05T01:00:00.000Z",
			"2026-11-06T01:00:00.000Z",
		]);
		assert.equal(next("FREQ=DAILY;COUNT=3", "2026-11-06T09:00:00+08:00", DTSTART), null);
	});

	it("COUNT counts occurrences before the window, not from it", () => {
		const DTSTART = "2026-11-04T09:00:00+08:00";
		assert.deepEqual(between("FREQ=DAILY;COUNT=3", "2026-11-05T00:00:00+08:00", "2026-11-30T23:59:00+08:00", DTSTART), [
			"2026-11-05T01:00:00.000Z",
			"2026-11-06T01:00:00.000Z",
		]);
	});

	it("treats UNTIL as inclusive of the local day", () => {
		// 00:30 local is 16:30Z on the previous UTC day; the local day is the 6th.
		const DTSTART = "2026-11-04T00:30:00+08:00";
		assert.deepEqual(between("FREQ=DAILY;UNTIL=20261106", "2026-11-01T00:00:00+08:00", "2026-11-30T23:59:00+08:00", DTSTART), [
			"2026-11-03T16:30:00.000Z",
			"2026-11-04T16:30:00.000Z",
			"2026-11-05T16:30:00.000Z",
		]);
		assert.equal(next("FREQ=DAILY;UNTIL=20261106", "2026-11-06T00:30:00+08:00", DTSTART), null);
	});
});

describe("nextOccurrence — hourly", () => {
	it("crosses midnight on the wall clock", () => {
		const DTSTART = "2026-11-04T22:00:00+08:00";
		assert.deepEqual(between("FREQ=HOURLY;INTERVAL=2", "2026-11-04T22:00:00+08:00", "2026-11-05T05:00:00+08:00", DTSTART), [
			"2026-11-04T14:00:00.000Z", // 22:00 local
			"2026-11-04T16:00:00.000Z", // 00:00 local, next day
			"2026-11-04T18:00:00.000Z", // 02:00 local
			"2026-11-04T20:00:00.000Z", // 04:00 local
		]);
		assert.equal(next("FREQ=HOURLY;INTERVAL=2", DTSTART, DTSTART), "2026-11-04T16:00:00.000Z");
	});
});

describe("occurrences — bounds", () => {
	const DTSTART = "2026-11-04T09:00:00+08:00";

	it("includes both window edges", () => {
		assert.deepEqual(between("FREQ=DAILY", "2026-11-04T09:00:00+08:00", "2026-11-06T09:00:00+08:00", DTSTART), [
			"2026-11-04T01:00:00.000Z",
			"2026-11-05T01:00:00.000Z",
			"2026-11-06T01:00:00.000Z",
		]);
	});

	it("honours limit", () => {
		assert.equal(between("FREQ=DAILY", "2026-11-01T00:00:00+08:00", "2026-12-01T00:00:00+08:00", DTSTART, 5).length, 5);
		assert.deepEqual(between("FREQ=DAILY", "2026-12-01T00:00:00+08:00", "2026-11-01T00:00:00+08:00", DTSTART), []);
	});

	it("returns an empty list for a rule exhausted before the window", () => {
		assert.deepEqual(
			between("FREQ=DAILY;COUNT=2", "2026-12-01T00:00:00+08:00", "2026-12-31T00:00:00+08:00", DTSTART),
			[],
		);
	});
});

describe("nextOccurrence — completion mode (`every!`)", () => {
	it("anchors on the completion time, not on the schedule", () => {
		// `every! 3 days`, due 4 Nov, completed two days late on 6 Nov → 9 Nov.
		assert.equal(
			next(
				"FREQ=DAILY;INTERVAL=3",
				"2026-11-06T09:00:00+08:00",
				"2026-11-02T09:00:00+08:00",
				"completion",
				"2026-11-06T09:00:00+08:00",
			),
			"2026-11-09T01:00:00.000Z",
		);
	});

	it("`every! weekday` completed on Saturday is due Monday", () => {
		assert.equal(
			next(
				"FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
				"2026-11-07T10:00:00+08:00",
				"2026-11-04T09:00:00+08:00",
				"completion",
				"2026-11-07T10:00:00+08:00",
			),
			"2026-11-09T02:00:00.000Z",
		);
	});

	it("`every! weekday` completed on Monday is due Tuesday", () => {
		assert.equal(
			next(
				"FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
				"2026-11-09T10:00:00+08:00",
				"2026-11-04T09:00:00+08:00",
				"completion",
				"2026-11-09T10:00:00+08:00",
			),
			"2026-11-10T02:00:00.000Z",
		);
	});

	it("never returns a time at or before the completion", () => {
		const completedAt = "2026-11-05T23:59:00+08:00";
		for (const rule of ["FREQ=DAILY", "FREQ=DAILY;INTERVAL=1", "FREQ=WEEKLY", "FREQ=MONTHLY"]) {
			const result = next(rule, completedAt, "2026-11-04T09:00:00+08:00", "completion", completedAt);
			assert.ok(result !== null, `${rule} should have a next occurrence`);
			assert.ok(
				new Date(result).getTime() > new Date(completedAt).getTime(),
				`${rule} returned ${result}, not after ${completedAt}`,
			);
		}
	});

	it("falls back to `after` when completedAt is not given", () => {
		assert.equal(
			next("FREQ=DAILY", "2026-11-06T09:00:00+08:00", "2026-11-02T09:00:00+08:00", "completion"),
			"2026-11-07T01:00:00.000Z",
		);
	});
});

describe("nextOccurrence — overdue fixed task", () => {
	it("advances to tomorrow, not to later today", () => {
		// Due yesterday 17:00; completed today at 10:00. Today's 17:00 is still
		// in the future, but the fixed rule is "if that is today, it is tomorrow".
		assert.equal(
			next("FREQ=DAILY", "2026-11-05T10:00:00+08:00", "2026-11-04T17:00:00+08:00"),
			"2026-11-06T09:00:00.000Z",
		);
	});

	it("still moves a weekly task to its next scheduled day", () => {
		// Due Friday 6 Nov; completed Friday at 10:00 → Monday 9 Nov.
		assert.equal(
			next("FREQ=WEEKLY;BYDAY=MO,WE,FR", "2026-11-06T10:00:00+08:00", "2026-11-04T09:00:00+08:00"),
			"2026-11-09T01:00:00.000Z",
		);
	});
});
