/**
 * The node pin ledger (WAFFLE M2, docs/waffle.md #12) — the server side
 * of graph pin/unpin (src/server/graph-pins.ts + PUT/GET /api/graph/pins).
 *
 * Hermetic: LH_DATA_DIR → a temp dir, set BEFORE the first import of the
 * server modules (the seam is env-at-module-load, see
 * tests/commit-positions.test.ts for the same harness).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { before, describe, it } from "node:test";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pins-"));

let commitGraphPins: (input: unknown) => string[];
let readGraphPins: () => string[];
let appendNode: (node: unknown) => void;

before(async () => {
	({ commitGraphPins, readGraphPins } = await import("../src/server/graph-pins.ts"));
	const { stores } = await import("../src/server/stores.ts");
	appendNode = stores.graphStore.appendNode as (node: unknown) => void;
	const node = (id: string) => ({
		id,
		name: id,
		statement: `${id} statement`,
		aliases: [],
		createdAt: "2026-10-28T00:00:00.000Z",
		provenance: [],
	});
	appendNode(node("n_a"));
	appendNode(node("n_b"));
});

describe("commitGraphPins (PUT /api/graph/pins)", () => {
	it("persists known ids and echoes the sanitized set", () => {
		const echoed = commitGraphPins({ pins: ["n_b", "n_a"] });
		assert.deepEqual(echoed, ["n_b", "n_a"]);
		assert.deepEqual(readGraphPins(), ["n_b", "n_a"]);
	});

	it("drops unknown ids (a pin on a dead node never lands)", () => {
		const echoed = commitGraphPins({ pins: ["n_a", "n_ghost"] });
		assert.deepEqual(echoed, ["n_a"]);
		assert.deepEqual(readGraphPins(), ["n_a"]);
	});

	it("collapses duplicates", () => {
		assert.deepEqual(commitGraphPins({ pins: ["n_a", "n_a", "n_b"] }), ["n_a", "n_b"]);
	});

	it("an empty set persists (unpin-everything is a real write)", () => {
		commitGraphPins({ pins: ["n_a", "n_b"] });
		assert.deepEqual(commitGraphPins({ pins: [] }), []);
		assert.deepEqual(readGraphPins(), []);
	});

	it("garbage bodies never throw and never wipe the ledger", () => {
		commitGraphPins({ pins: ["n_b"] });
		assert.deepEqual(commitGraphPins(null), ["n_b"], "null body → the current set");
		assert.deepEqual(commitGraphPins("junk"), ["n_b"]);
		assert.deepEqual(commitGraphPins({ pins: "nope" }), ["n_b"]);
		assert.deepEqual(readGraphPins(), ["n_b"]);
	});

	it("non-string pin entries drop silently", () => {
		assert.deepEqual(commitGraphPins({ pins: ["n_a", 42, null] }), ["n_a"]);
	});
});
