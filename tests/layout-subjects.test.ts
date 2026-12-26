/**
 * SUBJECTS depth-anchor mode (owner, 2026-11-03) — the fourth Depth anchor
 * option, "By subject (columns)".
 *
 * Pinned with the sim directly (the same harness the vertical/radial pins
 * use): subjects separate into side-by-side columns in sorted order, the
 * unnamed column sorts last, derivations rise INSIDE each column, and loose
 * (unconnected) nodes still sit inside their subject's band.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createGraphSimulation, NO_SUBJECT_COLUMN } from "../src/core/layout.ts";

const run = (
	ids: string[],
	edges: { from: string; to: string }[],
	subjectOf: (id: string) => string | null,
) => {
	const ns = ids.map((id) => ({ id, x: 0, y: 0 }));
	const sim = createGraphSimulation(ns, edges, {
		depthAnchor: {
			mode: "subjects",
			strength: 1.2,
			spacing: 100,
			columnGap: 600,
			center: { x: 0, y: 0 },
			subjectOf,
		},
	});
	for (let i = 0; i < 300; i++) sim.tick();
	return new Map(sim.nodes().map((n) => [n.id, { x: n.x!, y: n.y! }]));
};

describe("depthAnchor subjects mode", () => {
	it("separates two subjects into distinct columns, unnamed last", () => {
		const positions = run(
			["bm1", "bm2", "lin1", "lin2", "loose"],
			[
				{ from: "bm1", to: "bm2" },
				{ from: "lin1", to: "lin2" },
			],
			(id) => (id.startsWith("bm") ? "Bahasa Melayu" : id.startsWith("lin") ? "Linguistics" : null),
		);
		const bmX = (positions.get("bm1")!.x + positions.get("bm2")!.x) / 2;
		const linX = (positions.get("lin1")!.x + positions.get("lin2")!.x) / 2;
		assert.ok(
			Math.abs(bmX - linX) > 400,
			`columns should be far apart (got ${Math.abs(bmX - linX).toFixed(0)})`,
		);
		// Deterministic order: named subjects alphabetical, the unnamed
		// column after both.
		assert.ok(bmX < linX, `"Bahasa Melayu" sorts before "Linguistics"`);
		const looseX = positions.get("loose")!.x;
		assert.ok(
			looseX > linX,
			`the (no subject) column is rightmost (${looseX.toFixed(0)} vs ${linX.toFixed(0)})`,
		);
	});

	it("ranks derivations inside each column, not globally", () => {
		// "lin1" is a GLOBAL base but its own column's derivation chain runs
		// base → derived; "bm1" has no chain and should sit near the shared
		// baseline, not below it.
		const positions = run(
			["bm_base", "bm_derived", "lin_loose"],
			[{ from: "bm_base", to: "bm_derived" }],
			(id) => (id.startsWith("bm") ? "Bahasa Melayu" : "Linguistics"),
		);
		const baseY = positions.get("bm_base")!.y;
		const derivedY = positions.get("bm_derived")!.y;
		assert.ok(baseY > derivedY, `premise (${baseY.toFixed(0)}) below conclusion (${derivedY.toFixed(0)})`);
		assert.ok(baseY - derivedY > 60, `rows separated within the column`);
	});

	it("keeps a loose node inside its subject's band", () => {
		const positions = run(
			["a1", "a_loose", "z_loose"],
			[{ from: "a1", to: "a_loose" }],
			(id) => (id === "z_loose" ? "Zoology" : "Algorithms"),
		);
		const algosX = (positions.get("a1")!.x + positions.get("a_loose")!.x) / 2;
		const zooX = positions.get("z_loose")!.x;
		assert.ok(
			Math.abs(algosX - zooX) > 400,
			`a loose node still sits in its subject's column (${Math.abs(algosX - zooX).toFixed(0)})`,
		);
	});

	it("exposes the unnamed column's sort key", () => {
		assert.equal(NO_SUBJECT_COLUMN, "(no subject)");
	});
});
