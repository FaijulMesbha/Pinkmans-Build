import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseRule, serializeRule } from "../src/core/waffle/recurrence.ts";

// Task 04.1 — the RRULE subset parser. It accepts exactly the shapes the
// parser (segment 03) emits plus the BYMONTH/BYMONTHDAY/ordinal forms the
// engine expands, and it rejects everything else loudly.

const ROUND_TRIP = [
	"FREQ=DAILY",
	"FREQ=WEEKLY;BYDAY=MO,WE,FR",
	"FREQ=MONTHLY;BYDAY=2TU",
	"FREQ=MONTHLY;BYDAY=-1FR",
	"FREQ=MONTHLY;BYDAY=+1MO",
	"FREQ=MONTHLY;BYMONTHDAY=-1",
	"FREQ=WEEKLY;INTERVAL=3",
	"FREQ=HOURLY;INTERVAL=12",
	"FREQ=MONTHLY;INTERVAL=2",
	"FREQ=YEARLY",
	"FREQ=DAILY;UNTIL=20261231",
	"FREQ=DAILY;COUNT=21",
	"FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=4",
	"FREQ=MONTHLY;BYMONTH=3,6;BYMONTHDAY=15",
	"FREQ=DAILY;INTERVAL=2;UNTIL=2026-12-31",
];

describe("parseRule — round trip", () => {
	for (const rule of ROUND_TRIP) {
		it(`round-trips ${rule}`, () => {
			const parsed = parseRule(rule);
			const serialized = serializeRule(parsed);
			assert.deepEqual(parseRule(serialized), parsed);
			assert.equal(serializeRule(parseRule(serialized)), serialized);
		});
	}
});

describe("parseRule — fields", () => {
	it("defaults the interval to one", () => {
		assert.deepEqual(parseRule("FREQ=DAILY"), { freq: "DAILY", interval: 1 });
	});

	it("reads BYDAY weekdays (Monday = 1 … Sunday = 7)", () => {
		assert.deepEqual(parseRule("FREQ=WEEKLY;BYDAY=MO,WE,FR"), {
			freq: "WEEKLY",
			interval: 1,
			byDay: [{ weekday: 1 }, { weekday: 3 }, { weekday: 5 }],
		});
	});

	it("reads positive and negative BYDAY ordinals, with or without a plus", () => {
		assert.deepEqual(parseRule("FREQ=MONTHLY;BYDAY=2TU"), {
			freq: "MONTHLY",
			interval: 1,
			byDay: [{ ordinal: 2, weekday: 2 }],
		});
		assert.deepEqual(parseRule("FREQ=MONTHLY;BYDAY=+1MO"), {
			freq: "MONTHLY",
			interval: 1,
			byDay: [{ ordinal: 1, weekday: 1 }],
		});
		assert.deepEqual(parseRule("FREQ=MONTHLY;BYDAY=-1FR"), {
			freq: "MONTHLY",
			interval: 1,
			byDay: [{ ordinal: -1, weekday: 5 }],
		});
	});

	it("reads BYMONTHDAY, BYMONTH, COUNT and UNTIL", () => {
		assert.deepEqual(parseRule("FREQ=MONTHLY;BYMONTHDAY=-1"), {
			freq: "MONTHLY",
			interval: 1,
			byMonthDay: [-1],
		});
		assert.deepEqual(parseRule("FREQ=MONTHLY;BYMONTH=3,6;BYMONTHDAY=15"), {
			freq: "MONTHLY",
			interval: 1,
			byMonthDay: [15],
			byMonth: [3, 6],
		});
		assert.deepEqual(parseRule("FREQ=DAILY;COUNT=21"), { freq: "DAILY", interval: 1, count: 21 });
		assert.deepEqual(parseRule("FREQ=DAILY;UNTIL=20261231"), {
			freq: "DAILY",
			interval: 1,
			until: "2026-12-31",
		});
		assert.deepEqual(parseRule("FREQ=DAILY;UNTIL=2026-12-31"), {
			freq: "DAILY",
			interval: 1,
			until: "2026-12-31",
		});
	});

	it("accepts lowercase parts, as RFC 5545 allows", () => {
		assert.deepEqual(parseRule("freq=weekly;interval=2;byday=mo,we"), {
			freq: "WEEKLY",
			interval: 2,
			byDay: [{ weekday: 1 }, { weekday: 3 }],
		});
	});
});

describe("serializeRule — canonical form", () => {
	it("omits the default interval", () => {
		assert.equal(serializeRule(parseRule("FREQ=DAILY;INTERVAL=1")), "FREQ=DAILY");
	});

	it("serializes ordinals without a plus and prints UNTIL in basic form", () => {
		assert.equal(serializeRule(parseRule("FREQ=MONTHLY;BYDAY=+1MO")), "FREQ=MONTHLY;BYDAY=1MO");
		assert.equal(serializeRule(parseRule("FREQ=DAILY;UNTIL=2026-12-31")), "FREQ=DAILY;UNTIL=20261231");
	});
});

describe("parseRule — rejects", () => {
	const BAD = [
		"",
		"   ",
		"FREQ",
		"FREQ=",
		"FREQ=DAILY;",
		"FREQ=SECONDLY",
		"FREQ=MINUTELY",
		"FREQ=DAILY;COUNT=3;UNTIL=20261231",
		"FREQ=WEEKLY;BYDAY=XX",
		"FREQ=WEEKLY;BYDAY=2",
		"FREQ=WEEKLY;BYDAY=0TU",
		"FREQ=WEEKLY;BYDAY=6MO",
		"FREQ=WEEKLY;BYDAY=MO,,WE",
		"FREQ=DAILY;INTERVAL=0",
		"FREQ=DAILY;INTERVAL=-2",
		"FREQ=DAILY;INTERVAL=1.5",
		"FREQ=DAILY;COUNT=0",
		"FREQ=DAILY;BYMONTH=13",
		"FREQ=DAILY;BYMONTHDAY=0",
		"FREQ=DAILY;BYMONTHDAY=32",
		"FREQ=DAILY;UNTIL=2026-02-30",
		"FREQ=DAILY;UNTIL=20261301",
		"FREQ=DAILY;UNTIL=next friday",
		"FREQ=DAILY;WKST=MO",
		"FREQ=DAILY;FREQ=WEEKLY",
	];
	for (const rule of BAD) {
		it(`rejects ${JSON.stringify(rule)}`, () => {
			assert.throws(() => parseRule(rule));
		});
	}
});
