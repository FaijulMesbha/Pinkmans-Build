/**
 * Arrange-by-source (WAFFLE M2, docs/waffle.md #11): the deterministic
 * source-column layout behind the graph's "Arrange by source" action.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { arrangeBySource } from "../src/core/arrange-by-source.ts";
import type { Cluster } from "../src/core/contracts/graph.ts";

const cluster = (id: string, label: string | null, members: string[]): Cluster => ({
	id,
	label,
	members,
});

describe("arrangeBySource (the source-column layout)", () => {
	const nodes = ["a1", "a2", "a3", "b1", "b2", "o1"].map((id) => ({ id }));
	const clusters = [
		cluster("src_b", "Beta source", ["b1", "b2"]),
		cluster("src_a", "Alpha source", ["a1", "a2", "a3"]),
	];

	it("places EVERY node", () => {
		const out = arrangeBySource(nodes, clusters, new Map());
		assert.equal(out.size, nodes.length);
		for (const n of nodes) assert.ok(out.has(n.id));
	});

	it("groups each cluster into its own column; orphans trail in the last column", () => {
		const out = arrangeBySource(nodes, clusters, new Map());
		const colOf = (id: string) => out.get(id)!.x;
		// Labeled columns order by label: "Alpha source" before "Beta source".
		const colA = colOf("a1");
		const colB = colOf("b1");
		const colO = colOf("o1");
		assert.ok(colA < colB, "alpha column left of beta column");
		assert.ok(colB < colO, "orphan column trails");
		// Members share their column's x exactly.
		assert.equal(colOf("a2"), colA);
		assert.equal(colOf("a3"), colA);
		assert.equal(colOf("b2"), colB);
	});

	it("stacks members vertically inside a column", () => {
		const out = arrangeBySource(nodes, clusters, new Map());
		const ys = ["a1", "a2", "a3"].map((id) => out.get(id)!.y);
		const y1 = ys[0]!;
		const y2 = ys[1]!;
		const y3 = ys[2]!;
		assert.ok(y1 < y2 && y2 < y3, "deterministic id order top-to-bottom");
		assert.ok(y2 - y1 === y3 - y2, "even stacking pitch");
	});

	it("deterministic: same inputs, same positions", () => {
		const one = arrangeBySource(nodes, clusters, new Map());
		const two = arrangeBySource(nodes, clusters, new Map());
		assert.deepEqual([...one.entries()], [...two.entries()]);
	});

	it("centers each column near its previous centroid (minimal displacement)", () => {
		const previous = new Map<string, { x: number; y: number }>([
			["a1", { x: 40, y: 500 }],
			["a2", { x: 41, y: 510 }],
			["a3", { x: 42, y: 520 }],
			["b1", { x: 400, y: -300 }],
			["b2", { x: 401, y: -290 }],
			["o1", { x: 800, y: 0 }],
		]);
		const out = arrangeBySource(nodes, clusters, previous);
		const meanY = (ids: string[]) => ids.reduce((s, id) => s + out.get(id)!.y, 0) / ids.length;
		assert.ok(Math.abs(meanY(["a1", "a2", "a3"]) - 510) < 1e-9, "alpha column keeps its old center y");
		assert.ok(Math.abs(meanY(["b1", "b2"]) - -295) < 1e-9, "beta column keeps its old center y");
	});

	it("unlabeled clusters sort after labeled ones, by id", () => {
		const out = arrangeBySource(
			[{ id: "u1" }, { id: "z1" }],
			[cluster("src_z", null, ["z1"]), cluster("src_u", "Named", ["u1"])],
			new Map(),
		);
		assert.ok(out.get("u1")!.x < out.get("z1")!.x, "the named column comes first");
	});
});
