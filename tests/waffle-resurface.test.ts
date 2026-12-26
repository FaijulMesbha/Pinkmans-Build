/**
 * Segment 16 · task 16.2 — resurfacing selection (design §8.3 RESURFACED).
 *
 * The selector is PURE and clock-injected: the same input always yields the
 * same entries (no `Math.random`, no ambient clock), the ranking prefers old
 * entries whose words overlap this week's task titles (stop-worded token
 * overlap), then old entries with a `why`, then the rest of the old log. An
 * entry shown in the last 14 days never comes back inside that window, and
 * anything younger than 30 days is not a memory yet.
 *
 * The day gate (Mondays and Thursdays, §8.3) and the 14-day log prune live
 * here too so both are pinned against a fixed clock.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Entry } from "../src/core/waffle/types.ts";
import {
	RESURFACE_MIN_AGE_DAYS,
	isResurfaceDay,
	pickResurfaced,
	recentResurfacedIds,
	resurfaceTokens,
} from "../src/core/waffle/resurface.ts";

/** Sun 1 Nov 2026, 10:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T02:00:00.000Z");
const DAY = 86_400_000;

function daysAgo(days: number): string {
	return new Date(NOW.getTime() - days * DAY).toISOString();
}

const entry = (over: Partial<Entry> = {}): Entry => ({
	id: "entry-1",
	kind: "note",
	title: "A captured thought",
	body: "",
	why: null,
	collectionId: null,
	source: "web",
	createdAt: daysAgo(40),
	updatedAt: daysAgo(40),
	archivedAt: null,
	pinned: false,
	meta: {},
	...over,
});

const ids = (entries: readonly Entry[]): string[] => entries.map((row) => row.id);

describe("resurfaceTokens", () => {
	it("lowercases, splits on punctuation and drops one-letter and stop words", () => {
		assert.deepEqual(resurfaceTokens("The MATH201 integral, and a fix!"), [
			"math201",
			"integral",
			"fix",
		]);
		assert.deepEqual(resurfaceTokens("   "), []);
	});
});

describe("pickResurfaced", () => {
	it("is deterministic: same input, same entries, in any candidate order", () => {
		const candidates = [
			entry({ id: "c", title: "MATH201 limits", createdAt: daysAgo(45) }),
			entry({ id: "a", title: "MATH201 integrals", createdAt: daysAgo(50) }),
			entry({ id: "b", title: "A playlist", why: "it helps", createdAt: daysAgo(70) }),
		];
		const input = { candidates, thisWeekText: "MATH201 revision", now: NOW, recentlyShown: [] };
		const first = ids(pickResurfaced(input));
		const second = ids(pickResurfaced(input));
		const reordered = ids(pickResurfaced({ ...input, candidates: [...candidates].reverse() }));
		assert.deepEqual(first, second);
		assert.deepEqual(first, reordered);
		// A tie on overlap falls back to the id, never to Array#sort's
		// input order.
		assert.deepEqual(first, ["a", "c", "b"]);
	});

	it("prefers older entries with keyword overlap, then older entries with a why", () => {
		const overlap = entry({ id: "overlap", title: "Solved the MATH201 integral", body: "", createdAt: daysAgo(40) });
		const why = entry({ id: "why", title: "A study playlist", why: "it keeps me on task", createdAt: daysAgo(90) });
		const plain = entry({ id: "plain", title: "Unrelated memory", createdAt: daysAgo(120) });
		const picked = pickResurfaced({
			candidates: [plain, why, overlap],
			thisWeekText: "MATH201 problem set 4",
			now: NOW,
			recentlyShown: [],
		});
		assert.deepEqual(ids(picked), ["overlap", "why", "plain"]);
	});

	it("ranks more overlap first, and overlap through stop words does not count", () => {
		const two = entry({ id: "b-two", title: "MATH201 integral notes", createdAt: daysAgo(40) });
		const one = entry({ id: "a-one", title: "MATH201 lecture", createdAt: daysAgo(40) });
		const stop = entry({ id: "c-stop", title: "The integral of the day", createdAt: daysAgo(40) });
		const picked = pickResurfaced({
			candidates: [stop, one, two],
			thisWeekText: "MATH201 integral",
			now: NOW,
			recentlyShown: [],
		});
		assert.deepEqual(ids(picked), ["b-two", "a-one", "c-stop"]);
	});

	it("never resurfaces anything younger than 30 days, or an archived entry", () => {
		const young = entry({ id: "young", title: "MATH201 integrals", createdAt: daysAgo(RESURFACE_MIN_AGE_DAYS - 1) });
		const archived = entry({ id: "archived", title: "MATH201 integrals", archivedAt: daysAgo(1) });
		const old = entry({ id: "old", title: "MATH201 integrals", createdAt: daysAgo(30) });
		const picked = pickResurfaced({
			candidates: [young, archived, old],
			thisWeekText: "MATH201",
			now: NOW,
			recentlyShown: [],
		});
		assert.deepEqual(ids(picked), ["old"]);
	});

	it("hides entries shown in the recent window and honours the count", () => {
		const candidates = [
			entry({ id: "a", createdAt: daysAgo(40) }),
			entry({ id: "b", createdAt: daysAgo(41) }),
			entry({ id: "c", createdAt: daysAgo(42) }),
			entry({ id: "d", createdAt: daysAgo(43) }),
		];
		const blocked = new Set(["b"]);
		const picked = pickResurfaced({
			candidates,
			thisWeekText: "",
			now: NOW,
			recentlyShown: ["b"],
			count: 2,
		});
		assert.equal(picked.length, 2);
		assert.ok(!ids(picked).includes("b"));
		assert.ok(blocked.has("b"));
	});

	it("returns nothing when every candidate is too young or recently shown", () => {
		const picked = pickResurfaced({
			candidates: [
				entry({ id: "young", createdAt: daysAgo(5) }),
				entry({ id: "shown", createdAt: daysAgo(90) }),
			],
			thisWeekText: "anything",
			now: NOW,
			recentlyShown: ["shown"],
		});
		assert.deepEqual(picked, []);
	});

	it("survives junk in the candidate pool (duplicate ids, unparseable dates)", () => {
		const duplicate = entry({ id: "dup", title: "MATH201", createdAt: daysAgo(40) });
		const junkDate = entry({ id: "junk", createdAt: "not a date" });
		const picked = pickResurfaced({
			candidates: [duplicate, duplicate, junkDate],
			thisWeekText: "",
			now: NOW,
			recentlyShown: [],
		});
		assert.deepEqual(ids(picked), ["dup"]);
	});
});

describe("recentResurfacedIds", () => {
	it("keeps the log's ids from the last 14 days and drops older or broken stamps", () => {
		const shown = recentResurfacedIds(
			[
				{ id: "a", at: new Date(NOW.getTime() - 3 * DAY).toISOString() },
				{ id: "b", at: new Date(NOW.getTime() - 20 * DAY).toISOString() },
				{ id: "c", at: "nonsense" },
				{ id: "d", at: new Date(NOW.getTime() - 13.9 * DAY).toISOString() },
				{ id: "d", at: new Date(NOW.getTime() - 1 * DAY).toISOString() },
			],
			NOW,
		);
		assert.deepEqual(shown, ["a", "d"]);
	});
});

describe("isResurfaceDay", () => {
	const at = (iso: string): Date => new Date(iso);

	it("is true on Mondays and Thursdays in the context timezone", () => {
		// Mon 2 Nov 2026 10:00 KL; Thu 5 Nov 2026 10:00 KL.
		assert.equal(isResurfaceDay(at("2026-11-02T02:00:00.000Z"), "Asia/Kuala_Lumpur"), true);
		assert.equal(isResurfaceDay(at("2026-11-05T02:00:00.000Z"), "Asia/Kuala_Lumpur"), true);
	});

	it("is false on every other local day", () => {
		assert.equal(isResurfaceDay(NOW, "Asia/Kuala_Lumpur"), false); // Sunday
		assert.equal(isResurfaceDay(at("2026-11-03T02:00:00.000Z"), "Asia/Kuala_Lumpur"), false);
		assert.equal(isResurfaceDay(at("2026-11-04T02:00:00.000Z"), "Asia/Kuala_Lumpur"), false);
		assert.equal(isResurfaceDay(at("2026-11-06T02:00:00.000Z"), "Asia/Kuala_Lumpur"), false);
	});
});
