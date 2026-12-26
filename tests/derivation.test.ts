/**
 * Derivation-focus walks (WAFFLE M2, docs/waffle.md #9): the premise
 * ancestry / dependant descendants of one node over the snapshot's
 * LOGICAL edge list. Pure + browser-safe; these pins hold the contract
 * the renderer's highlight channel consumes.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { derivationAncestry, derivationDependants } from "../src/core/derivation.ts";

const e = (from: string, to: string) => ({ from, to });

describe("derivationAncestry (premise ancestry over logical edges)", () => {
	it("a single arrow: ancestry = premise + itself", () => {
		const out = derivationAncestry([e("a", "b")], "b");
		assert.deepEqual([...out].sort(), ["a", "b"]);
	});

	it("a chain walks transitively (c ← b ← a)", () => {
		const out = derivationAncestry([e("a", "b"), e("b", "c")], "c");
		assert.deepEqual([...out].sort(), ["a", "b", "c"]);
	});

	it("a diamond converges without duplication", () => {
		const out = derivationAncestry([e("a", "b"), e("a", "c"), e("b", "d"), e("c", "d")], "d");
		assert.deepEqual([...out].sort(), ["a", "b", "c", "d"]);
	});

	it("an unrelated node is not lit", () => {
		const out = derivationAncestry([e("a", "b"), e("x", "y")], "b");
		assert.deepEqual([...out].sort(), ["a", "b"]);
	});

	it("a cycle terminates (cycle-safe): the mutual pair lights together, the tail does not climb in", () => {
		const out = derivationAncestry([e("a", "b"), e("b", "a"), e("b", "c")], "a");
		assert.deepEqual([...out].sort(), ["a", "b"]);
	});

	it("a chain into the cycle lights the cycle plus the tail", () => {
		const out = derivationAncestry([e("a", "b"), e("b", "a"), e("b", "c")], "c");
		assert.deepEqual([...out].sort(), ["a", "b", "c"]);
	});

	it("self-loops are ignored", () => {
		const out = derivationAncestry([e("a", "a"), e("a", "b")], "b");
		assert.deepEqual([...out].sort(), ["a", "b"]);
	});

	it("a standalone root lights only itself", () => {
		assert.deepEqual([...derivationAncestry([], "solo")], ["solo"]);
	});
});

describe("derivationDependants (the reverse walk)", () => {
	it("follows in-edges: a's dependants are everything derived from it", () => {
		const out = derivationDependants([e("a", "b"), e("b", "c"), e("x", "c")], "a");
		assert.deepEqual([...out].sort(), ["a", "b", "c"]);
	});

	it("does not climb (ancestors are never dependants)", () => {
		// a → b → c and d → c: every one of a, b, d is c's ANCESTOR — a
		// dependant walk from c must stay put (nothing derives from c).
		const out = derivationDependants([e("a", "b"), e("b", "c"), e("d", "c")], "c");
		assert.deepEqual([...out].sort(), ["c"]);
	});

	it("ancestry gathers every premise branch (the mirror case)", () => {
		const out = derivationAncestry([e("a", "b"), e("b", "c"), e("d", "c")], "c");
		assert.deepEqual([...out].sort(), ["a", "b", "c", "d"]);
	});

	it("mirrors ancestry: dependants of a root in a cycle stay cycle-safe", () => {
		const out = derivationDependants([e("a", "b"), e("b", "a")], "a");
		assert.deepEqual([...out].sort(), ["a", "b"]);
	});
});
