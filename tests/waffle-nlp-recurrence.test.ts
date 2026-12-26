import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseCapture, type ParseContext } from "../src/core/waffle/nlp.ts";

// Recurrence phrases translate to RFC 5545 RRULE strings; segment 04 expands
// them. The parser never expands a rule itself — except that `starting <date>`
// is returned through `dueAt` as the first occurrence (design §8.2).

const NOW = new Date("2026-11-04T01:00:00.000Z"); // Wed 4 Nov 2026, 09:00 +08

function ctx(overrides: Partial<ParseContext> = {}): ParseContext {
	return {
		now: NOW,
		timeZone: "Asia/Kuala_Lumpur",
		projects: [],
		labels: [],
		smartDates: true,
		...overrides,
	};
}

interface Row {
	text: string;
	title: string;
	rule: string | null;
	mode?: "fixed" | "completion";
	dueAt?: string | null;
	dueHasTime?: boolean;
}

const ROWS: Row[] = [
	{ text: "water plants every day", title: "water plants", rule: "FREQ=DAILY" },
	{ text: "water plants daily", title: "water plants", rule: "FREQ=DAILY" },
	{
		text: "standup every weekday",
		title: "standup",
		rule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
	},
	{
		text: "standup every workday",
		title: "standup",
		rule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
	},
	{ text: "gym every mon,wed", title: "gym", rule: "FREQ=WEEKLY;BYDAY=MO,WE" },
	{ text: "gym every monday, friday", title: "gym", rule: "FREQ=WEEKLY;BYDAY=MO,FR" },
	{ text: "review every 2nd tue", title: "review", rule: "FREQ=MONTHLY;BYDAY=2TU" },
	{ text: "review every 3rd wednesday", title: "review", rule: "FREQ=MONTHLY;BYDAY=3WE" },
	{ text: "review every last friday", title: "review", rule: "FREQ=MONTHLY;BYDAY=-1FR" },
	{ text: "rent every last day of month", title: "rent", rule: "FREQ=MONTHLY;BYMONTHDAY=-1" },
	{
		text: "rent every last day of the month",
		title: "rent",
		rule: "FREQ=MONTHLY;BYMONTHDAY=-1",
	},
	{ text: "report every 3 weeks", title: "report", rule: "FREQ=WEEKLY;INTERVAL=3" },
	{ text: "check every 12 hours", title: "check", rule: "FREQ=HOURLY;INTERVAL=12" },
	{ text: "meet every 2 months", title: "meet", rule: "FREQ=MONTHLY;INTERVAL=2" },
	{ text: "review every year", title: "review", rule: "FREQ=YEARLY" },

	// --- completion mode ------------------------------------------------
	{
		text: "clean every! 2 days",
		title: "clean",
		rule: "FREQ=DAILY;INTERVAL=2",
		mode: "completion",
	},
	{ text: "clean every day", title: "clean", rule: "FREQ=DAILY", mode: "fixed" },

	// --- starting / until / for -----------------------------------------
	{
		text: "pay every month starting 2026-11-10",
		title: "pay",
		rule: "FREQ=MONTHLY",
		dueAt: "2026-11-09T16:00:00.000Z",
	},
	{ text: "water every day until 2026-12-31", title: "water", rule: "FREQ=DAILY;UNTIL=20261231" },
	{ text: "study every day for 3 weeks", title: "study", rule: "FREQ=DAILY;COUNT=21" },
	{ text: "study every week for 4 weeks", title: "study", rule: "FREQ=WEEKLY;COUNT=4" },
	{
		text: "study every 2 weeks for 4 weeks",
		title: "study",
		rule: "FREQ=WEEKLY;INTERVAL=2;COUNT=2",
	},
	{
		text: "run every! 3 days until 2026-12-01",
		title: "run",
		rule: "FREQ=DAILY;INTERVAL=3;UNTIL=20261201",
		mode: "completion",
	},

	// --- with a time ----------------------------------------------------
	{
		text: "water every day at 5pm",
		title: "water",
		rule: "FREQ=DAILY",
		dueAt: "2026-11-04T09:00:00.000Z",
		dueHasTime: true,
	},
	{
		text: "daily standup at 9am",
		title: "standup",
		rule: "FREQ=DAILY",
		dueAt: "2026-11-04T01:00:00.000Z",
		dueHasTime: true,
	},

	// --- not recurrences ------------------------------------------------
	{ text: "everything is fine", title: "everything is fine", rule: null },
	{ text: "everyday low prices", title: "everyday low prices", rule: null },
];

describe("parseCapture — recurrence", () => {
	for (const row of ROWS) {
		it(`parses ${JSON.stringify(row.text)}`, () => {
			const parsed = parseCapture(row.text, ctx());
			assert.equal(parsed.title, row.title);
			assert.equal(parsed.recurrenceRule, row.rule);
			assert.equal(parsed.recurrenceMode, row.rule === null ? null : (row.mode ?? "fixed"));
			assert.equal(parsed.dueAt, row.dueAt ?? null);
			assert.equal(parsed.dueHasTime, row.dueHasTime ?? false);
		});
	}
});

describe("parseCapture — recurrence tokens", () => {
	it("records the whole phrase as one recurrence token", () => {
		const parsed = parseCapture("water every 3 weeks", ctx());
		assert.deepEqual(parsed.tokens, [
			{ kind: "recurrence", start: 6, end: 19, value: "FREQ=WEEKLY;INTERVAL=3" },
		]);
	});

	it("swallows the starting/until clauses into the token", () => {
		const text = "pay every month starting 2026-11-10";
		const parsed = parseCapture(text, ctx());
		assert.equal(parsed.tokens.length, 1);
		assert.equal(parsed.tokens[0]!.kind, "recurrence");
		assert.equal(parsed.tokens[0]!.start, 4);
		assert.equal(parsed.tokens[0]!.end, text.length);
		assert.equal(parsed.tokens[0]!.value, "FREQ=MONTHLY");
	});

	it("disables recurrence with smartDates off", () => {
		const parsed = parseCapture("water every day", ctx({ smartDates: false }));
		assert.equal(parsed.recurrenceRule, null);
		assert.equal(parsed.recurrenceMode, null);
		assert.equal(parsed.title, "water every day");
		assert.deepEqual(parsed.tokens, []);
	});
});
