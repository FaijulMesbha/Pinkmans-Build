/**
 * The collision force (WAFFLE M2, docs/waffle.md #12): the grid-binned
 * pair repulsion inside createGraphSimulation — the live sim's
 * anti-overlap floor. The engine law ("same inputs, same layout") pins
 * hard here: the force must be deterministic and must not perturb a
 * settled layout that has no overlaps.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createGraphSimulation, type LayoutNode } from "../src/core/layout.ts";

const run = (
	nodes: { id: string; x: number; y: number; fx?: number | null; fy?: number | null }[],
	padding: number,
	ticks = 120,
): Map<string, { x: number; y: number }> => {
	const simNodes: LayoutNode[] = nodes.map((n) => ({ ...n }));
	const sim = createGraphSimulation(simNodes, [], {
		collision: { radiusOf: (id) => (id.startsWith("arg_") ? 0 : 2), padding },
		chargeStrength: 0, // isolate the force under test — no repulsion field
	});
	for (let i = 0; i < ticks; i++) sim.tick();
	return new Map(simNodes.map((n) => [n.id, { x: n.x ?? 0, y: n.y ?? 0 }]));
};

describe("collision force (the anti-overlap floor)", () => {
	it("separates two overlapping discs beyond radius+radius+padding", () => {
		const out = run(
			[
				{ id: "a", x: 0, y: 0 },
				{ id: "b", x: 1, y: 0 }, // min separation = 2 + 2 + 4 = 8
			],
			4,
		);
		const d = Math.hypot(out.get("a")!.x - out.get("b")!.x, out.get("a")!.y - out.get("b")!.y);
		assert.ok(d >= 8 - 1e-6, `separated to ${d} ≥ 8`);
	});

	it("already-separated nodes stay put (no perturbation of a clean layout)", () => {
		const clean = [
			{ id: "a", x: 0, y: 0 },
			{ id: "b", x: 100, y: 0 },
		];
		const out = run(clean, 4);
		assert.equal(out.get("a")!.x, 0);
		assert.equal(out.get("a")!.y, 0);
		assert.equal(out.get("b")!.x, 100);
		assert.equal(out.get("b")!.y, 0);
	});

	it("zero-radius nodes (the imp geometry points) never collide", () => {
		const out = run(
			[
				{ id: "n_a", x: 0, y: 0 },
				{ id: "arg_x", x: 0.5, y: 0 }, // radius 0 — no push either way
			],
			4,
		);
		assert.equal(out.get("arg_x")!.x, 0.5);
		assert.equal(out.get("n_a")!.x, 0);
	});

	it("a pinned node is a static obstacle: only the free node moves", () => {
		const out = run(
			[
				{ id: "pin", x: 0, y: 0, fx: 0, fy: 0 },
				{ id: "free", x: 1, y: 0 },
			],
			4,
		);
		assert.equal(out.get("pin")!.x, 0, "the pinned node never moves");
		const d = Math.hypot(out.get("pin")!.x - out.get("free")!.x, out.get("pin")!.y - out.get("free")!.y);
		assert.ok(d >= 8 - 1e-6, `the free node fled to distance ${d} ≥ 8`);
	});

	it("deterministic: identical seeds produce identical layouts", () => {
		const seed = () => [
			{ id: "a", x: 0, y: 0 },
			{ id: "b", x: 2, y: 1 },
			{ id: "c", x: -1, y: 2 },
			{ id: "d", x: 3, y: -2 },
		];
		const one = run(seed(), 6);
		const two = run(seed(), 6);
		assert.deepEqual([...one.entries()], [...two.entries()]);
	});

	it("padding 0 (or absent) turns the force off exactly", () => {
		const nodes = [
			{ id: "a", x: 0, y: 0 },
			{ id: "b", x: 1, y: 0 },
		];
		const off = run(nodes, 0);
		assert.equal(off.get("a")!.x, 0);
		assert.equal(off.get("b")!.x, 1);
	});
});
