import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { classify, buildCapture } from "../src/core/waffle/capture.ts";
import { parseCapture, type ParseContext } from "../src/core/waffle/nlp.ts";
import type { EntryKind } from "../src/core/waffle/types.ts";

// Classification (design §8.1, §8.4): an explicit chip wins; otherwise the
// words decide, and a temporal or priority token makes the capture
// actionable — that is what creates the linked task in segment 05.

const NOW = new Date("2026-11-04T01:00:00.000Z"); // Wed 4 Nov 2026, 09:00 +08

function ctx(overrides: Partial<ParseContext> = {}): ParseContext {
	return {
		now: NOW,
		timeZone: "Asia/Kuala_Lumpur",
		projects: [{ id: "p-work", name: "Work" }],
		labels: [{ id: "l-admin", name: "admin" }],
		smartDates: true,
		...overrides,
	};
}

function parsed(text: string) {
	return parseCapture(text, ctx());
}

describe("classify — words", () => {
	const preferences = ["i like this film", "I love the book", "liked the pasta", "favourite cafe", "favorite song"];
	for (const text of preferences) {
		it(`classifies ${JSON.stringify(text)} as a preference`, () => {
			const result = classify(text, null, parsed(text));
			assert.equal(result.kind, "preference");
			assert.equal(result.actionable, false);
		});
	}

	const solutions = ["solved the bug", "fixed the login", "it works now", "the fix was redis"];
	for (const text of solutions) {
		it(`classifies ${JSON.stringify(text)} as a solution`, () => {
			const result = classify(text, null, parsed(text));
			assert.equal(result.kind, "solution");
			assert.equal(result.actionable, false);
		});
	}

	it("does not read a keyword out of a word", () => {
		for (const text of ["disliked the film", "unfixed", "prefixed the call"]) {
			assert.equal(classify(text, null, parsed(text)).kind, "capture", text);
		}
	});

	it("defaults to capture without a keyword or a token", () => {
		const result = classify("just some words", null, parsed("just some words"));
		assert.equal(result.kind, "capture");
		assert.equal(result.actionable, false);
	});
});

describe("classify — actionable", () => {
	const temporal: [string, string][] = [
		["call the dentist tomorrow", "date"],
		["call at 5pm", "time"],
		["water the plants every day", "recurrence"],
		["buy milk !2", "priority"],
	];
	for (const [text, why] of temporal) {
		it(`marks a capture actionable on a ${why} token`, () => {
			const result = classify(text, null, parsed(text));
			assert.equal(result.kind, "capture");
			assert.equal(result.actionable, true);
		});
	}

	const matrix: [EntryKind | null, string, EntryKind, boolean][] = [
		[null, "call mom tomorrow", "capture", true],
		[null, "call mom", "capture", false],
		["capture", "call mom tomorrow", "capture", true],
		["capture", "call mom", "capture", false],
		["note", "call mom tomorrow", "note", false],
		["win", "call mom tomorrow", "win", false],
		["preference", "nice cafe tomorrow", "preference", false],
		["solution", "fixed it tomorrow", "solution", false],
	];
	for (const [chip, text, kind, actionable] of matrix) {
		it(`chip=${String(chip)} on ${JSON.stringify(text)} is ${kind}/${String(actionable)}`, () => {
			const result = classify(text, chip, parsed(text));
			assert.equal(result.kind, kind);
			assert.equal(result.actionable, actionable);
		});
	}

	it("lets a preference word win over a date", () => {
		// The words say "memory", the date says "when" — the memory wins and
		// no task is created.
		const text = "i liked the ramen place 12/11";
		const result = classify(text, null, parsed(text));
		assert.equal(result.kind, "preference");
		assert.equal(result.actionable, false);
		assert.ok(parsed(text).dueAt, "the date still parses");
	});
});

describe("buildCapture", () => {
	it("parses and classifies in one call", () => {
		const result = buildCapture({ text: "call the dentist tomorrow", ctx: ctx() });
		assert.equal(result.parsed.title, "call the dentist");
		assert.equal(result.parsed.dueAt, "2026-11-04T16:00:00.000Z");
		assert.equal(result.parsed.kind, "capture");
		assert.equal(result.kind, "capture");
		assert.equal(result.actionable, true);
	});

	it("honours an explicit chip", () => {
		const result = buildCapture({ text: "call the dentist tomorrow", chip: "note", ctx: ctx() });
		assert.equal(result.kind, "note");
		assert.equal(result.actionable, false);
		assert.equal(result.parsed.dueAt, "2026-11-04T16:00:00.000Z");
	});

	it("treats an omitted chip as no chip", () => {
		const omitted = buildCapture({ text: "call the dentist tomorrow", ctx: ctx() });
		const explicit = buildCapture({ text: "call the dentist tomorrow", chip: null, ctx: ctx() });
		assert.deepEqual(omitted, explicit);
	});

	it("is idempotent on an already-clean title", () => {
		const first = buildCapture({ text: "call the dentist", ctx: ctx() });
		const again = buildCapture({ text: first.parsed.title, ctx: ctx() });
		assert.equal(again.parsed.title, "call the dentist");
		assert.deepEqual(again.parsed.tokens, []);
		assert.equal(again.kind, "capture");
		assert.equal(again.actionable, false);
	});

	it("round-trips a Bangla title byte-identically", () => {
		const text = "আজকের কাজ tomorrow";
		const result = buildCapture({ text, ctx: ctx() });
		assert.equal(result.parsed.title, "আজকের কাজ");
		assert.equal(result.kind, "capture");
		assert.equal(result.actionable, true);
	});

	it("is deterministic", () => {
		const a = buildCapture({ text: "call at 5pm #work @admin", ctx: ctx() });
		const b = buildCapture({ text: "call at 5pm #work @admin", ctx: ctx() });
		assert.deepEqual(a, b);
	});
});
