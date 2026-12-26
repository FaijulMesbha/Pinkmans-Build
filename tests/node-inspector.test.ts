/**
 * Node inspector helpers (WAFFLE M2, docs/waffle.md #9): anchor labels,
 * member chains, birth source, and per-source anchor grouping — the pure
 * half of the upgraded detail card.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	anchorsBySource,
	birthSourceOf,
	chainsTouching,
	formatAnchorLabel,
	formatDerivationLine,
} from "../src/core/node-inspector.ts";
import type { GraphChain, GraphNode, ProvenancePoint } from "../src/core/contracts/graph.ts";

const point = (chatId: string, anchor?: string): ProvenancePoint =>
	anchor ? { chatId, messageId: "", anchor } : { chatId, messageId: "" };

const node = (provenance: ProvenancePoint[]) =>
	({ id: "n_x", name: "X", statement: "X", aliases: [], createdAt: "", provenance }) as GraphNode;

const chain = (id: string, premises: string[], conclusion: string): GraphChain => ({
	id,
	premises,
	conclusion,
	provenance: [],
	createdAt: "2026-01-01T00:00:00.000Z",
});

describe("formatAnchorLabel (the M1 anchor vocabulary)", () => {
	it("names the three anchor kinds", () => {
		assert.equal(formatAnchorLabel("p3"), "page 3");
		assert.equal(formatAnchorLabel("s12"), "slide 12");
		assert.equal(formatAnchorLabel("sec2"), "section 2");
	});

	it("renders unknown schemes raw — never guessed", () => {
		assert.equal(formatAnchorLabel("loc17"), "loc17");
		assert.equal(formatAnchorLabel("s"), "s");
		assert.equal(formatAnchorLabel(""), "");
	});
});

describe("chainsTouching (member chains)", () => {
	const chains = [
		chain("arg_b", ["n_x"], "n_c"),
		chain("arg_a", ["n_p", "n_x"], "n_q"),
		chain("arg_c", ["n_y"], "n_z"),
	];

	it("includes chains citing the node as premise or conclusion", () => {
		const touching = chainsTouching("n_x", chains);
		assert.deepEqual(
			touching.map((c) => c.id),
			["arg_a", "arg_b"], // sorted by id — the determinism law
		);
	});

	it("excludes unrelated chains and dedupes nothing (ids unique)", () => {
		assert.deepEqual(chainsTouching("n_z", chains).map((c) => c.id), ["arg_c"]);
		assert.deepEqual(chainsTouching("n_absent", chains), []);
	});
});

describe("formatDerivationLine (A ∧ B ⟹ C)", () => {
	it("joins premises with ∧ and derives with ⟹", () => {
		const line = formatDerivationLine({ premises: ["n_b", "n_a"], conclusion: "n_c" }, {
			n_a: { name: "Alpha" },
			n_b: { name: "Beta" },
			n_c: { name: "Gamma" },
		});
		assert.equal(line, "Alpha ∧ Beta ⟹ Gamma");
	});

	it("single premise: no ∧", () => {
		assert.equal(
			formatDerivationLine({ premises: ["n_a"], conclusion: "n_b" }, { n_a: { name: "A" }, n_b: { name: "B" } }),
			"A ⟹ B",
		);
	});

	it("unknown ids fall back raw (honest, never guessed)", () => {
		assert.equal(formatDerivationLine({ premises: ["zz"], conclusion: "n_c" }, { n_c: { name: "C" } }), "zz ⟹ C");
	});
});

describe("birthSourceOf + anchorsBySource (provenance reads)", () => {
	it("birth is the first provenance point's source (birthSessionOf's rule)", () => {
		assert.equal(birthSourceOf(node([point("chat_b"), point("chat_a")])), "chat_b");
		assert.equal(birthSourceOf(node([])), null);
	});

	it("anchors group per source, first-seen order, deduped", () => {
		const anchors = anchorsBySource(
			node([
				point("src_a", "s5"),
				point("src_a", "s5"), // duplicate — dropped
				point("chat_1"),
				point("src_a", "s2"), // first-seen order: s5 before s2
				point("src_b", "p3"),
			]),
		);
		assert.deepEqual(
			[...anchors.entries()].map(([k, v]) => [k, v]),
			[
				["src_a", ["s5", "s2"]],
				["src_b", ["p3"]],
			],
		);
	});

	it("sources without anchors are absent from the map", () => {
		const anchors = anchorsBySource(node([point("chat_1"), point("chat_2")]));
		assert.equal(anchors.size, 0);
	});
});
