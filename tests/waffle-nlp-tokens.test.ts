import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseCapture, type ParseContext } from "../src/core/waffle/nlp.ts";

// Token vocabulary (design §8.4): times, priority, project, label, and the
// title rebuild. The clock is Wednesday 2026-11-04 09:00 +08 unless a test
// says otherwise. A time with no date is the next time that time comes round.

const NOW = new Date("2026-11-04T01:00:00.000Z"); // Wed 4 Nov 2026, 09:00 +08

const PROJECTS = [
	{ id: "p-work", name: "Work" },
	{ id: "p-home", name: "Home" },
	{ id: "p-waffle", name: "Waffle Core" },
	{ id: "p-bn", name: "কাজ" },
];

const LABELS = [
	{ id: "l-admin", name: "admin" },
	{ id: "l-errand", name: "errand" },
	{ id: "l-bn", name: "কাজ" },
];

function ctx(overrides: Partial<ParseContext> = {}): ParseContext {
	return {
		now: NOW,
		timeZone: "Asia/Kuala_Lumpur",
		projects: PROJECTS,
		labels: LABELS,
		smartDates: true,
		...overrides,
	};
}

interface Row {
	text: string;
	title: string;
	dueAt?: string | null;
	dueHasTime?: boolean;
	priority?: 1 | 2 | 3 | 4;
	projectId?: string | null;
	labelIds?: string[];
}

const ROWS: Row[] = [
	// --- times, with and without a date ---------------------------------
	{ text: "pay rent tomorrow at 5pm", title: "pay rent", dueAt: "2026-11-05T09:00:00.000Z", dueHasTime: true },
	{ text: "call at 5pm tomorrow", title: "call", dueAt: "2026-11-05T09:00:00.000Z", dueHasTime: true },
	{ text: "lunch at noon", title: "lunch", dueAt: "2026-11-04T04:00:00.000Z", dueHasTime: true },
	{ text: "call at 17:30", title: "call", dueAt: "2026-11-04T09:30:00.000Z", dueHasTime: true },
	{ text: "call at 5:30pm", title: "call", dueAt: "2026-11-04T09:30:00.000Z", dueHasTime: true },
	{ text: "call at 12pm", title: "call", dueAt: "2026-11-04T04:00:00.000Z", dueHasTime: true },
	// 12am is midnight; today's has passed, so it rolls to tomorrow.
	{ text: "call at 12am", title: "call", dueAt: "2026-11-04T16:00:00.000Z", dueHasTime: true },
	{ text: "midnight snack", title: "snack", dueAt: "2026-11-04T16:00:00.000Z", dueHasTime: true },
	{ text: "evening review", title: "review", dueAt: "2026-11-04T11:00:00.000Z", dueHasTime: true },
	{ text: "standup 9:30am !2 #work @admin", title: "standup", dueAt: "2026-11-04T01:30:00.000Z", dueHasTime: true, priority: 2, projectId: "p-work", labelIds: ["l-admin"] },
	// Invalid clock times are not tokens.
	{ text: "call at 13pm", title: "call at 13pm", dueAt: null },
	{ text: "call at 25:00", title: "call at 25:00", dueAt: null },

	// --- priority -------------------------------------------------------
	{ text: "urgent p3 task", title: "urgent task", priority: 3 },
	{ text: "buy !1 milk", title: "buy milk", priority: 1 },
	{ text: "buy !4 milk", title: "buy milk", priority: 4 },
	// A bare ! and an out-of-range !5 are not priorities.
	{ text: "buy !5 apples", title: "buy !5 apples" },
	{ text: "buy ! apples", title: "buy ! apples" },
	{ text: "wow!", title: "wow!" },

	// --- project --------------------------------------------------------
	{ text: "call mom #work", title: "call mom", projectId: "p-work" },
	{ text: "call mom #WORK", title: "call mom", projectId: "p-work" },
	{ text: "read #waf", title: "read", projectId: "p-waffle" },
	{ text: "learn #rust", title: "learn #rust", projectId: null },
	{ text: "plan #work #home", title: "plan", projectId: "p-work" },
	// Not projects: a C# suffix, a numeric tag, a bare #.
	{ text: "fix C# bug", title: "fix C# bug", projectId: null },
	{ text: "#1 priority", title: "#1 priority", projectId: null },
	{ text: "add #", title: "add #", projectId: null },

	// --- label ----------------------------------------------------------
	{ text: "call @admin", title: "call", labelIds: ["l-admin"] },
	{ text: "call @adm @errand", title: "call", labelIds: ["l-admin", "l-errand"] },
	{ text: "call @unknown", title: "call @unknown", labelIds: [] },
	{ text: "mail user@host", title: "mail user@host", labelIds: [] },

	// --- title rebuild --------------------------------------------------
	{ text: "  pay   rent   tomorrow  ", title: "pay rent", dueAt: "2026-11-04T16:00:00.000Z" },
	{ text: "buy 🎁 tomorrow", title: "buy 🎁", dueAt: "2026-11-04T16:00:00.000Z" },
	{ text: "লিখুন @কাজ", title: "লিখুন", labelIds: ["l-bn"] },
];

describe("parseCapture — tokens", () => {
	for (const row of ROWS) {
		it(`parses ${JSON.stringify(row.text)}`, () => {
			const parsed = parseCapture(row.text, ctx());
			assert.equal(parsed.title, row.title);
			assert.equal(parsed.dueAt, row.dueAt ?? null);
			assert.equal(parsed.dueHasTime, row.dueHasTime ?? false);
			assert.equal(parsed.priority, row.priority ?? 4);
			assert.equal(parsed.projectId, row.projectId ?? null);
			assert.deepEqual(parsed.labelIds, row.labelIds ?? []);
		});
	}
});

describe("parseCapture — token spans and values", () => {
	it("indexes the original string and records useful values", () => {
		const parsed = parseCapture("standup 9:30am !2 #work @admin", ctx());
		assert.deepEqual(parsed.tokens, [
			{ kind: "time", start: 8, end: 14, value: "09:30" },
			{ kind: "priority", start: 15, end: 17, value: "2" },
			{ kind: "project", start: 18, end: 23, value: "p-work" },
			{ kind: "label", start: 24, end: 30, value: "l-admin" },
		]);
	});

	it("includes the 'at' prefix in the time span", () => {
		const parsed = parseCapture("call at 5pm", ctx());
		assert.deepEqual(parsed.tokens, [{ kind: "time", start: 5, end: 11, value: "17:00" }]);
	});

	it("keeps date tokens in document order before later tokens", () => {
		const parsed = parseCapture("pay rent tomorrow at 5pm", ctx());
		assert.deepEqual(parsed.tokens, [
			{ kind: "date", start: 9, end: 17, value: "2026-11-05" },
			{ kind: "time", start: 18, end: 24, value: "17:00" },
		]);
	});

	it("requires a unique prefix and prefers an exact name", () => {
		const projects = [
			{ id: "a", name: "Work" },
			{ id: "b", name: "Workshop" },
		];
		assert.equal(parseCapture("x #work", ctx({ projects })).projectId, "a");
		assert.equal(parseCapture("x #wor", ctx({ projects })).projectId, null);
		assert.equal(parseCapture("x #workshop", ctx({ projects })).projectId, "b");
	});

	it("does not pull a token out of the middle of a word", () => {
		for (const text of ["x#work", "get@admin", "!3way", "sp1", "5pmx", "at5pm"]) {
			const parsed = parseCapture(text, ctx());
			assert.deepEqual(parsed.tokens, [], text);
		}
	});
});

describe("parseCapture — morning frame", () => {
	// 06:00 +08, so the morning time words are still ahead today.
	const early = new Date("2026-11-03T22:00:00.000Z");

	it("maps morning, afternoon, evening and night", () => {
		const cases: [string, string][] = [
			["morning run", "2026-11-04T01:00:00.000Z"],
			["afternoon nap", "2026-11-04T06:00:00.000Z"],
			["night shift", "2026-11-04T13:00:00.000Z"],
		];
		for (const [text, dueAt] of cases) {
			const parsed = parseCapture(text, ctx({ now: early }));
			assert.equal(parsed.dueAt, dueAt, text);
			assert.equal(parsed.dueHasTime, true, text);
		}
	});
});

describe("parseCapture — smartDates off", () => {
	it("keeps priority, project and label recognition", () => {
		const parsed = parseCapture(
			"call tomorrow !2 #work @admin at 5pm",
			ctx({ smartDates: false }),
		);
		assert.equal(parsed.title, "call tomorrow at 5pm");
		assert.equal(parsed.dueAt, null);
		assert.equal(parsed.priority, 2);
		assert.equal(parsed.projectId, "p-work");
		assert.deepEqual(parsed.labelIds, ["l-admin"]);
		assert.deepEqual(
			parsed.tokens.map((t) => t.kind),
			["priority", "project", "label"],
		);
	});
});

describe("parseCapture — reminders", () => {
	it("leaves the reminder offset to a later segment", () => {
		const parsed = parseCapture("call mom tomorrow", ctx());
		assert.equal(parsed.reminderOffsetMin, null);
	});
});
