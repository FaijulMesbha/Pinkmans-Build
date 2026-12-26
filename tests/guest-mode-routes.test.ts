/**
 * GUEST MODE at the route layer (guest-session wave, 2026-11-03): the
 * graph route's ?source=shared door serves the owner's exported snapshot
 * read-only in guest mode (404 when the mirror file is absent/corrupt)
 * and ignores the parameter everywhere else; /api/keys 404s in guest mode
 * — the isolation belt for the owner-shared auth file.
 *
 * Route handlers driven directly (Request in, Response out) — the house
 * pattern (tests/waffle-schedule-route.test.ts). Env (LH_DATA_DIR, the
 * guest flags, LH_SHARED_GRAPH_FILE) is set BEFORE the route imports —
 * LH_DATA_DIR is the env-at-module-load seam; the guest flags are read
 * per call, so the tests toggle them around requests and restore in after().
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-guest-routes-"));
process.env.LH_DATA_DIR = DATA_DIR;

/** A minimal owner-side export, GraphSnapshot-complete (see
 *  src/core/contracts/graph.ts — every required field present). */
const SHARED_PAYLOAD = {
	revision: 7,
	writtenAt: "2026-11-03T10:00:00.000Z",
	snapshot: {
		nodes: [],
		propositions: [],
		edges: [],
		logicalEdges: [],
		impLinks: [],
		chains: [],
		sessions: {},
		fileSources: {},
	},
};
const SHARED_FILE = path.join(DATA_DIR, "owner-export.json");
fs.writeFileSync(SHARED_FILE, JSON.stringify(SHARED_PAYLOAD), "utf-8");

const originalGuestMode = process.env.LH_GUEST_MODE;
const originalSharedGraphFile = process.env.LH_SHARED_GRAPH_FILE;
process.env.LH_GUEST_MODE = "1";
process.env.LH_SHARED_GRAPH_FILE = SHARED_FILE;

const graphRoute = await import("../app/api/graph/route.ts");
const keysRoute = await import("../app/api/keys/route.ts");
const keyRoute = await import("../app/api/keys/[id]/route.ts");

after(() => {
	if (originalGuestMode === undefined) delete process.env.LH_GUEST_MODE;
	else process.env.LH_GUEST_MODE = originalGuestMode;
	if (originalSharedGraphFile === undefined) delete process.env.LH_SHARED_GRAPH_FILE;
	else process.env.LH_SHARED_GRAPH_FILE = originalSharedGraphFile;
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

interface GraphBody {
	readOnly?: boolean;
	sharedRevision?: number;
	nodes?: unknown[];
	error?: string;
}

describe("GET /api/graph?source=shared (the guest's read-only mirror)", () => {
	it("in guest mode serves the owner's snapshot read-only, with its revision", async () => {
		const res = await graphRoute.GET(new Request("http://localhost/api/graph?source=shared"));
		assert.equal(res.status, 200);
		const body = (await res.json()) as GraphBody;
		assert.equal(body.readOnly, true, "the UI's hide-the-edit-affordances contract");
		assert.equal(body.sharedRevision, 7);
		assert.ok(Array.isArray(body.nodes), "the snapshot is present");
	});

	it("OUTSIDE guest mode the parameter is simply ignored (own graph)", async () => {
		const original = process.env.LH_GUEST_MODE;
		try {
			delete process.env.LH_GUEST_MODE;
			const res = await graphRoute.GET(new Request("http://localhost/api/graph?source=shared"));
			assert.equal(res.status, 200);
			const body = (await res.json()) as GraphBody;
			assert.equal(body.readOnly, undefined, "no read-only flag on the owner's own view");
			assert.equal(body.sharedRevision, undefined);
			assert.ok(Array.isArray(body.nodes), "a valid (empty) own snapshot from the fresh data dir");
		} finally {
			if (original === undefined) delete process.env.LH_GUEST_MODE;
			else process.env.LH_GUEST_MODE = original;
		}
	});

	it("in guest mode with the mirror file MISSING → 404 with a clear error", async () => {
		const original = process.env.LH_SHARED_GRAPH_FILE;
		try {
			process.env.LH_SHARED_GRAPH_FILE = path.join(DATA_DIR, "never-exported.json");
			const res = await graphRoute.GET(new Request("http://localhost/api/graph?source=shared"));
			assert.equal(res.status, 404);
			assert.deepEqual(JSON.parse(await res.text()), { error: "shared graph is not available" });
		} finally {
			if (original === undefined) delete process.env.LH_SHARED_GRAPH_FILE;
			else process.env.LH_SHARED_GRAPH_FILE = original;
		}
	});
});

describe("GET /api/keys (the owner-shared auth file's belt)", () => {
	it("404s in guest mode", async () => {
		const res = await keysRoute.GET();
		assert.equal(res.status, 404);
		assert.deepEqual(JSON.parse(await res.text()), { error: "not found" });
	});

	it("stays 200 outside guest mode", async () => {
		const original = process.env.LH_GUEST_MODE;
		try {
			delete process.env.LH_GUEST_MODE;
			const res = await keysRoute.GET();
			assert.equal(res.status, 200);
		} finally {
			if (original === undefined) delete process.env.LH_GUEST_MODE;
			else process.env.LH_GUEST_MODE = original;
		}
	});
});

describe("PUT/DELETE /api/keys/:id (the owner-shared auth file's write belt)", () => {
	it("both 404 in guest mode before any store call", async () => {
		const params = () => ({ params: Promise.resolve({ id: "OPENROUTER_API_KEY" }) });
		const put = await keyRoute.PUT(
			new Request("http://localhost/api/keys/OPENROUTER_API_KEY", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ value: "not-a-real-key" }),
			}),
			params(),
		);
		assert.equal(put.status, 404);
		assert.deepEqual(JSON.parse(await put.text()), { error: "not found" });

		const del = await keyRoute.DELETE(
			new Request("http://localhost/api/keys/OPENROUTER_API_KEY", { method: "DELETE" }),
			params(),
		);
		assert.equal(del.status, 404);
		assert.deepEqual(JSON.parse(await del.text()), { error: "not found" });
	});
});
