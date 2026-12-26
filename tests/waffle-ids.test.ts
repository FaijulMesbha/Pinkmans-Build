import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { newId, orderKey } from "../src/core/waffle/ids.ts";

// Ids must sort by creation time in plain string order (segment 05's cursor
// is `created_at DESC, id DESC`); order keys must always leave room between
// two neighbours without renumbering the list.

/** A deterministic rand so the tests never flake. */
function seeded(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 4294967296;
	};
}

describe("newId", () => {
	it("sorts lexicographically by creation time", () => {
		const base = Date.UTC(2026, 10, 4, 1, 0, 0);
		const rand = seeded(7);
		const times = [
			base,
			base + 1,
			base + 1_000,
			base + 60_000,
			base + 86_400_000,
			base + 365 * 86_400_000,
			base + 20 * 365 * 86_400_000,
		];
		const ids = times.map((t) => newId(t, rand));
		for (let i = 1; i < ids.length; i++) {
			assert.ok(ids[i - 1]! < ids[i]!, `${ids[i - 1]} sorts before ${ids[i]}`);
		}
	});

	it("is a fixed-width base32 id with a time prefix and a random suffix", () => {
		const rand = seeded(99);
		const id = newId(Date.UTC(2026, 10, 4, 9), rand);
		assert.match(id, /^[0-9A-HJKMNP-TV-Z]{20}$/);
		// Same millisecond, different randomness: distinct ids, same prefix.
		const twin = newId(Date.UTC(2026, 10, 4, 9), rand);
		assert.equal(id.slice(0, 10), twin.slice(0, 10));
		assert.notEqual(id, twin);
	});

	it("is reproducible for a given clock and rand", () => {
		const a = newId(1_800_000_000_000, seeded(3));
		const b = newId(1_800_000_000_000, seeded(3));
		assert.equal(a, b);
	});

	it("rejects a clock it cannot encode", () => {
		assert.throws(() => newId(-1), /non-negative/);
		assert.throws(() => newId(Number.POSITIVE_INFINITY), /integer/);
	});
});

describe("orderKey", () => {
	it("returns a random middle key for an empty list", () => {
		const a = orderKey(null, null);
		const b = orderKey(null, null);
		assert.ok(a.length > 0 && b.length > 0);
		assert.notEqual(a, b);
		// middle of the space: not at either end of the alphabet
		assert.ok(a > "1" && a < "z", `${a} is an interior key`);
		assert.ok(!a.endsWith("0"));
	});

	it("appends after the last key and prepends before the first", () => {
		const first = orderKey(null, null);
		const after = orderKey(first, null);
		const before = orderKey(null, first);
		assert.ok(before < first, `${before} < ${first}`);
		assert.ok(first < after, `${first} < ${after}`);
	});

	it("places a key strictly between two neighbours", () => {
		const a = "5";
		const b = "6";
		const mid = orderKey(a, b);
		assert.ok(a < mid && mid < b, `${a} < ${mid} < ${b}`);
	});

	it("keeps placing keys between keys that are adjacent or prefixes of each other", () => {
		let a = "1";
		let b = "11";
		for (let i = 0; i < 10; i++) {
			const mid = orderKey(a, b);
			assert.ok(a < mid && mid < b, `${a} < ${mid} < ${b}`);
			b = mid;
		}
		let low = null as string | null;
		let high = "1";
		for (let i = 0; i < 10; i++) {
			const mid = orderKey(low, high);
			assert.ok(mid < high, `${mid} < ${high}`);
			if (low !== null) assert.ok(low < mid);
			high = mid;
		}
	});

	it("keeps 200 random insertions sorted", () => {
		const rand = seeded(42);
		const keys: string[] = [];
		for (let n = 0; n < 200; n++) {
			const at = Math.floor(rand() * (keys.length + 1));
			const a = at === 0 ? null : keys[at - 1]!;
			const b = at === keys.length ? null : keys[at]!;
			const key = orderKey(a, b);
			keys.splice(at, 0, key);
			for (let i = 1; i < keys.length; i++) {
				assert.ok(keys[i - 1]! < keys[i]!, `insertion ${n}: ${keys[i - 1]} < ${keys[i]}`);
			}
		}
		assert.equal(keys.length, 200);
		assert.equal(new Set(keys).size, 200);
	});

	it("refuses inverted bounds", () => {
		assert.throws(() => orderKey("b", "a"), /not before/);
		assert.throws(() => orderKey("a", "a"), /not before/);
	});
});
