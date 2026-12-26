import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseCapture, type ParseContext } from "../src/core/waffle/nlp.ts";

// Table-driven date recognition (design §8.2, §8.4 C4). The clock is injected:
// `NOW` is Wednesday 2026-11-04 09:00 in Asia/Kuala_Lumpur (+08), so a local
// midnight due lands at 16:00Z the day before. Nothing here may depend on the
// host's clock or zone.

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
	/** ISO-8601 UTC; null means "no date parsed". */
	dueAt: string | null;
	dueHasTime?: boolean;
}

const ROWS: Row[] = [
	// --- relative words -------------------------------------------------
	{ text: "call the dentist tomorrow", title: "call the dentist", dueAt: "2026-11-04T16:00:00.000Z" },
	{ text: "tmrw gym", title: "gym", dueAt: "2026-11-04T16:00:00.000Z" },
	{ text: "pay rent today", title: "pay rent", dueAt: "2026-11-03T16:00:00.000Z" },
	{ text: "write report TOMORROW", title: "write report", dueAt: "2026-11-04T16:00:00.000Z" },
	{ text: "tonight", title: "tonight", dueAt: "2026-11-04T13:00:00.000Z", dueHasTime: true },

	// --- weekdays -------------------------------------------------------
	// Wed 4 Nov 2026: the coming Saturday is 7 Nov.
	{ text: "brunch on saturday", title: "brunch on", dueAt: "2026-11-06T16:00:00.000Z" },
	{ text: "review mon", title: "review", dueAt: "2026-11-08T16:00:00.000Z" },
	// "next friday" from a Wednesday is the coming Friday (strictly after today).
	{ text: "ship next friday", title: "ship", dueAt: "2026-11-05T16:00:00.000Z" },
	{ text: "ship this friday", title: "ship", dueAt: "2026-11-05T16:00:00.000Z" },
	// "this monday" is the coming Monday, never the one that has passed.
	{ text: "plan this monday", title: "plan", dueAt: "2026-11-08T16:00:00.000Z" },

	// --- month + day ----------------------------------------------------
	{ text: "exam nov 20", title: "exam", dueAt: "2026-11-19T16:00:00.000Z" },
	{ text: "exam 20 november", title: "exam", dueAt: "2026-11-19T16:00:00.000Z" },
	{ text: "exam nov. 20", title: "exam", dueAt: "2026-11-19T16:00:00.000Z" },
	{ text: "exam 20 nov 2027", title: "exam", dueAt: "2027-11-19T16:00:00.000Z" },
	// A month/day already behind us rolls to next year.
	{ text: "renew 1/1", title: "renew", dueAt: "2026-12-31T16:00:00.000Z" },

	// --- numeric --------------------------------------------------------
	{ text: "flight 2026-12-11", title: "flight", dueAt: "2026-12-10T16:00:00.000Z" },
	// Day-first: 12/11 is 12 November, the owner's locale.
	{ text: "flight 12/11", title: "flight", dueAt: "2026-11-11T16:00:00.000Z" },
	{ text: "flight 12/11/2027", title: "flight", dueAt: "2027-11-11T16:00:00.000Z" },

	// --- relative counts ------------------------------------------------
	{ text: "follow up in 3 days", title: "follow up", dueAt: "2026-11-06T16:00:00.000Z" },
	{ text: "follow up in 3 weeks", title: "follow up", dueAt: "2026-11-24T16:00:00.000Z" },
	{ text: "follow up in 1 month", title: "follow up", dueAt: "2026-12-03T16:00:00.000Z" },

	// --- month boundaries -----------------------------------------------
	{ text: "close books end of month", title: "close books", dueAt: "2026-11-29T16:00:00.000Z" },
	{ text: "pay the 20th", title: "pay", dueAt: "2026-11-19T16:00:00.000Z" },
	// the 1st has passed this month, so it is next month's.
	{ text: "pay the 1st", title: "pay", dueAt: "2026-11-30T16:00:00.000Z" },
	// November has no 31st: roll forward to the next month that does.
	{ text: "pay the 31st", title: "pay", dueAt: "2026-12-30T16:00:00.000Z" },

	// --- not dates -------------------------------------------------------
	{ text: "tomorrowish plan", title: "tomorrowish plan", dueAt: null },
	{ text: "no date here", title: "no date here", dueAt: null },
	// Invalid calendar days are left alone rather than invented.
	{ text: "meet on 31/02", title: "meet on 31/02", dueAt: null },
	{ text: "meet on nov 31", title: "meet on nov 31", dueAt: null },
];

describe("parseCapture — dates", () => {
	for (const row of ROWS) {
		it(`parses ${JSON.stringify(row.text)}`, () => {
			const parsed = parseCapture(row.text, ctx());
			assert.equal(parsed.title, row.title);
			assert.equal(parsed.dueAt, row.dueAt);
			assert.equal(parsed.dueHasTime, row.dueHasTime ?? false);
		});
	}
});

describe("parseCapture — date tokens", () => {
	it("records the span in the original string and the local date value", () => {
		const parsed = parseCapture("call the dentist tomorrow", ctx());
		assert.deepEqual(parsed.tokens, [
			{ kind: "date", start: 17, end: 25, value: "2026-11-05" },
		]);
	});

	it("keeps token order in document order", () => {
		const parsed = parseCapture("tomorrow exam next friday", ctx());
		assert.deepEqual(
			parsed.tokens.map((t) => [t.kind, t.start, t.end]),
			[
				["date", 0, 8],
				["date", 14, 25],
			],
		);
		// The first date wins when a sentence holds two.
		assert.equal(parsed.dueAt, "2026-11-04T16:00:00.000Z");
	});

	it("keeps the original text when stripping would leave nothing", () => {
		const parsed = parseCapture("2026-11-05", ctx());
		assert.equal(parsed.title, "2026-11-05");
		assert.equal(parsed.dueAt, "2026-11-04T16:00:00.000Z");
		assert.equal(parsed.tokens.length, 1);
	});
});

describe("parseCapture — Friday frames", () => {
	// Friday 6 Nov 2026, 09:00 +08.
	const friday = new Date("2026-11-06T01:00:00.000Z");

	it("treats 'next friday' on a Friday as +7 days, not today", () => {
		const parsed = parseCapture("review next friday", ctx({ now: friday }));
		assert.equal(parsed.dueAt, "2026-11-12T16:00:00.000Z");
	});

	it("treats 'this friday' on a Friday as today", () => {
		const parsed = parseCapture("review this friday", ctx({ now: friday }));
		assert.equal(parsed.dueAt, "2026-11-05T16:00:00.000Z");
	});

	it("treats a bare weekday on that weekday as today", () => {
		const parsed = parseCapture("review friday", ctx({ now: friday }));
		assert.equal(parsed.dueAt, "2026-11-05T16:00:00.000Z");
	});
});

describe("parseCapture — smartDates off", () => {
	const off = ctx({ smartDates: false });

	it("leaves dates in the title and parses no date", () => {
		const parsed = parseCapture("call the dentist tomorrow", off);
		assert.equal(parsed.title, "call the dentist tomorrow");
		assert.equal(parsed.dueAt, null);
		assert.equal(parsed.dueHasTime, false);
		assert.deepEqual(parsed.tokens, []);
	});

});

describe("parseCapture — Unicode", () => {
	it("parses an English date inside a Bangla sentence and leaves the Bangla byte-identical", () => {
		const text = "আজকের কাজ tomorrow";
		const parsed = parseCapture(text, ctx());
		assert.equal(parsed.title, "আজকের কাজ");
		assert.equal(parsed.dueAt, "2026-11-04T16:00:00.000Z");
		const token = parsed.tokens[0];
		assert.ok(token);
		assert.equal(token.start, text.indexOf("tomorrow"));
		assert.equal(token.end, text.length);
	});

	it("does not read a date out of a word", () => {
		for (const text of ["tomorrowish", "extoday", "tomorrowআজ"]) {
			const parsed = parseCapture(text, ctx());
			assert.equal(parsed.dueAt, null, text);
			assert.deepEqual(parsed.tokens, [], text);
		}
	});
});

describe("parseCapture — determinism", () => {
	it("returns identical output for identical input", () => {
		const a = parseCapture("call the dentist tomorrow", ctx());
		const b = parseCapture("call the dentist tomorrow", ctx());
		assert.deepEqual(a, b);
	});
});
