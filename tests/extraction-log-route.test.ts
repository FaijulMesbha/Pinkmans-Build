/**
 * Route tests for GET /api/extraction-log (waffle fork, docs/waffle.md
 * #15). Hermetic: LH_DATA_DIR → a temp dir, set BEFORE the first import —
 * the route imports the @/src/core barrel, which binds the stores' PATHS
 * at import time (the graph-pins test's lesson).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { before, describe, it } from "node:test";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-xlog-route-"));

let GET: (req: Request) => Promise<Response>;
let recordExtractionLog: (typeof import("../src/core/extraction-log.ts"))["recordExtractionLog"];
let clearExtractionLog: (typeof import("../src/core/extraction-log.ts"))["clearExtractionLog"];

before(async () => {
	({ GET } = await import("../app/api/extraction-log/route.ts"));
	({ recordExtractionLog, clearExtractionLog } = await import("../src/core/extraction-log.ts"));
});

const poke = (message: string) =>
	recordExtractionLog({
		jobKey: "src_route",
		sourceId: "src_route",
		kind: "notes",
		stage: "pipeline",
		level: "info",
		message,
	});

describe("GET /api/extraction-log", () => {
	it("serves the journal as {entries, cursor}", async () => {
		clearExtractionLog();
		poke("pipeline start");
		const res = await GET(new Request("http://localhost/api/extraction-log"));
		assert.equal(res.status, 200);
		const body = (await res.json()) as { entries: { message: string }[]; cursor: number };
		assert.equal(body.entries.length, 1);
		assert.equal(body.entries[0]!.message, "pipeline start");
		assert.ok(Number.isInteger(body.cursor) && body.cursor > 0);
	});

	it("?since= returns only newer lines (the panel's incremental poll)", async () => {
		clearExtractionLog();
		const first = poke("one");
		poke("two");
		const res = await GET(new Request(`http://localhost/api/extraction-log?since=${first.seq}`));
		assert.equal(res.status, 200);
		const body = (await res.json()) as { entries: { message: string }[] };
		assert.deepEqual(
			body.entries.map((e) => e.message),
			["two"],
		);
	});

	it("400 on a malformed or negative since", async () => {
		const bad = await GET(new Request("http://localhost/api/extraction-log?since=nope"));
		assert.equal(bad.status, 400);
		const negative = await GET(new Request("http://localhost/api/extraction-log?since=-1"));
		assert.equal(negative.status, 400);
	});
});
