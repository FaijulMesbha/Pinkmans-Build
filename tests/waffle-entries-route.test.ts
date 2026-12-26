/**
 * Segment 05 · task 05.3 — the routes, the search index and the event.
 *
 * The route handlers are driven directly (Request in, Response out) exactly
 * as the existing app tests do; the data dir is a temp directory set before
 * the first import, so the host's live data is never touched.
 *
 * Acceptance pinned here (brief 05.3): POST twice with one key → one row and
 * an identical response; GET returns it; a `waffle-changed` listener
 * registered through src/core/events.ts fires ONCE per mutation and never on
 * a replay; keyword search finds a body word; DELETE hard removes the index
 * row; a key reused with a different payload is 409.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-entries-route-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { searchKeyword } = await import("../src/server/waffle/search-index.ts");
const { subscribe } = await import("../src/core/events.ts");
const entriesRoute = await import("../app/api/waffle/entries/route.ts");
const entryRoute = await import("../app/api/waffle/entries/[id]/route.ts");

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
}

beforeEach(freshDb);

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function request(
	method: string,
	url = "http://localhost/api/waffle/entries",
	options: { body?: unknown; headers?: Record<string, string> } = {},
): Request {
	const headers: Record<string, string> = { ...options.headers };
	if (options.body !== undefined) headers["content-type"] = "application/json";
	return new Request(url, {
		method,
		headers,
		...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
	});
}

function withId(id: string): { params: Promise<{ id: string }> } {
	return { params: Promise.resolve({ id }) };
}

/** Subscribe for the duration of one test; returns the collected events. */
function listen(): { events: ServerEvent[]; off: () => void } {
	const events: ServerEvent[] = [];
	const off = subscribe((event) => events.push(event));
	return { events, off };
}

function count(table: "entries" | "tasks" | "search_index"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

async function postCapture(
	body: Record<string, unknown>,
	key = "route-key",
	deviceId = "device-route",
): Promise<Response> {
	return entriesRoute.POST(
		request("POST", "http://localhost/api/waffle/entries", {
			body,
			headers: { "idempotency-key": key, "x-lh-device-id": deviceId },
		}),
	);
}

describe("POST /api/waffle/entries", () => {
	it("requires the Idempotency-Key header (400 without it)", async () => {
		const response = await entriesRoute.POST(
			request("POST", "http://localhost/api/waffle/entries", { body: { text: "no key" } }),
		);
		assert.equal(response.status, 400);
		assert.equal(count("entries"), 0);
	});

	it("rejects an empty text and an unknown chip (400)", async () => {
		const empty = await postCapture({ text: "   " });
		assert.equal(empty.status, 400);
		const chip = await postCapture({ text: "x", chip: "task" });
		assert.equal(chip.status, 400);
		assert.equal(count("entries"), 0);
	});

	it("returns { entry, task, parsed } and writes the linked task", async () => {
		const response = await postCapture({ text: "call the dentist tomorrow 5pm" });
		assert.equal(response.status, 200);
		const body = (await response.json()) as {
			entry: { id: string; kind: string; title: string };
			task: { id: string; dueAt: string; entryId: string; priority: number } | null;
			parsed: { dueAt: string; title: string };
		};
		assert.equal(body.entry.kind, "capture");
		assert.equal(body.entry.title, "call the dentist");
		assert.ok(body.task);
		assert.equal(body.task.entryId, body.entry.id);
		assert.equal(body.task.priority, 4);

		const stored = (await (await entryRoute.GET(request("GET"), withId(body.entry.id))).json()) as {
			id: string;
		};
		assert.equal(stored.id, body.entry.id);
	});

	it("is idempotent: one key, one row, one identical response", async () => {
		const first = await postCapture({ text: "call the dentist tomorrow 5pm" }, "dup-key");
		const firstBody: unknown = await first.json();
		const second = await postCapture({ text: "call the dentist tomorrow 5pm" }, "dup-key");
		const secondBody: unknown = await second.json();

		assert.equal(first.status, 200);
		assert.equal(second.status, 200);
		assert.deepEqual(secondBody, firstBody);
		assert.equal(count("entries"), 1);
		assert.equal(count("tasks"), 1);
	});

	it("is 409 when the same key is reused with a different payload", async () => {
		await postCapture({ text: "buy milk" }, "conflict-key");
		const response = await postCapture({ text: "buy bread" }, "conflict-key");
		assert.equal(response.status, 409);
		assert.equal(count("entries"), 1);
	});

	it("scopes the key per device", async () => {
		await postCapture({ text: "from the laptop" }, "shared", "device-a");
		const response = await postCapture({ text: "from the phone" }, "shared", "device-b");
		assert.equal(response.status, 200);
		assert.equal(count("entries"), 2);
	});
});

describe("GET /api/waffle/entries", () => {
	it("lists newest first and walks the cursor", async () => {
		for (let i = 0; i < 3; i++) await postCapture({ text: `note ${i}` }, `list-${i}`);
		const first = (await (await entriesRoute.GET(request("GET", "http://localhost/api/waffle/entries?limit=2"))).json()) as {
			entries: { id: string }[];
			next: string | null;
		};
		assert.equal(first.entries.length, 2);
		assert.ok(first.next);

		const second = (await (
			await entriesRoute.GET(
				request("GET", `http://localhost/api/waffle/entries?limit=2&cursor=${first.next ?? ""}`),
			)
		).json()) as { entries: { id: string }[]; next: string | null };
		assert.equal(second.entries.length, 1);
		assert.equal(second.next, null);
	});

	it("validates kind and limit", async () => {
		assert.equal((await entriesRoute.GET(request("GET", "http://localhost/api/waffle/entries?kind=task"))).status, 400);
		assert.equal((await entriesRoute.GET(request("GET", "http://localhost/api/waffle/entries?limit=0"))).status, 400);
	});
});

describe("waffle-changed", () => {
	it("fires once per mutation, not per row, and never on a replay", async () => {
		const { events, off } = listen();
		try {
			await postCapture({ text: "call the dentist tomorrow 5pm" }, "event-key");
			assert.deepEqual(
				events.map((event) => event.type),
				["waffle-changed"],
				"entry + task is one fact",
			);

			await postCapture({ text: "call the dentist tomorrow 5pm" }, "event-key");
			assert.equal(events.length, 1, "a replay writes nothing and emits nothing");

			const listed = (await (await entriesRoute.GET(request("GET"))).json()) as {
				entries: { id: string }[];
			};
			const id = listed.entries[0]?.id ?? "";
			await entryRoute.PATCH(
				request("PATCH", `http://localhost/api/waffle/entries/${id}`, { body: { title: "renamed" } }),
				withId(id),
			);
			assert.equal(events.length, 2);

			await entryRoute.DELETE(
				request("DELETE", `http://localhost/api/waffle/entries/${id}?soft=0`),
				withId(id),
			);
			assert.equal(events.length, 3);
			assert.deepEqual(
				events.map((event) => event.type),
				["waffle-changed", "waffle-changed", "waffle-changed"],
			);
		} finally {
			off();
		}
	});
});

describe("the search index", () => {
	it("indexes an entry and finds a body word after a PATCH", async () => {
		const created = (await (await postCapture({ text: "a quiet note" }, "index-key")).json()) as {
			entry: { id: string };
		};
		assert.deepEqual(searchKeyword("quiet").map((hit) => hit.ownerId), [created.entry.id]);

		await entryRoute.PATCH(
			request("PATCH", `http://localhost/api/waffle/entries/${created.entry.id}`, {
				body: { body: "the xylophone is loud" },
			}),
			withId(created.entry.id),
		);

		const hits = searchKeyword("xylophone");
		assert.equal(hits.length, 1);
		assert.equal(hits[0]?.ownerType, "entry");
		assert.equal(hits[0]?.ownerId, created.entry.id);
		assert.equal(typeof hits[0]?.score, "number");
	});

	it("indexes the linked task too", async () => {
		await postCapture({ text: "call the dentist tomorrow 5pm" }, "index-task");
		const hits = searchKeyword("dentist", { types: ["task"] });
		assert.equal(hits.length, 1);
		assert.equal(hits[0]?.ownerType, "task");
	});

	it("hard delete removes the entry's and the task's index rows", async () => {
		const created = (await (await postCapture({ text: "call the dentist tomorrow 5pm" }, "index-delete")).json()) as {
			entry: { id: string };
		};
		assert.equal(count("search_index"), 2);

		await entryRoute.DELETE(
			request("DELETE", `http://localhost/api/waffle/entries/${created.entry.id}?soft=0`),
			withId(created.entry.id),
		);

		assert.equal(count("search_index"), 0);
		assert.deepEqual(searchKeyword("dentist"), []);
	});

	it("rebuildSearchIndex re-derives the index from the source tables", async () => {
		const { rebuildSearchIndex } = await import("../src/server/waffle/search-index.ts");
		await postCapture({ text: "call the dentist tomorrow 5pm" }, "rebuild");
		waffleDb().prepare("DELETE FROM search_index").run();
		waffleDb().exec("INSERT INTO search_fts (search_fts) VALUES ('rebuild')");
		assert.deepEqual(searchKeyword("dentist"), []);

		const rows = rebuildSearchIndex();
		assert.equal(rows, 2, "entry + task");
		assert.equal(searchKeyword("dentist").length, 2, "entry and task both match");
	});
});

describe("GET/PATCH/DELETE /api/waffle/entries/[id]", () => {
	it("returns 404 for an unknown id on every method", async () => {
		assert.equal((await entryRoute.GET(request("GET"), withId("missing"))).status, 404);
		assert.equal(
			(await entryRoute.PATCH(request("PATCH", "http://localhost/x", { body: { title: "x" } }), withId("missing")))
				.status,
			404,
		);
		assert.equal((await entryRoute.DELETE(request("DELETE"), withId("missing"))).status, 404);
	});

	it("soft deletes by default and still returns the archived row", async () => {
		const created = (await (await postCapture({ text: "archive me" }, "archive-key")).json()) as {
			entry: { id: string };
		};

		const response = await entryRoute.DELETE(request("DELETE"), withId(created.entry.id));
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { ok: true, hard: false });

		const fetched = (await (await entryRoute.GET(request("GET"), withId(created.entry.id))).json()) as {
			archivedAt: string | null;
		};
		assert.notEqual(fetched.archivedAt, null);

		const hidden = (await (
			await entriesRoute.GET(request("GET", "http://localhost/api/waffle/entries?includeArchived=0"))
		).json()) as { entries: unknown[] };
		assert.equal(hidden.entries.length, 0);
		const shown = (await (await entriesRoute.GET(request("GET"))).json()) as { entries: unknown[] };
		assert.equal(shown.entries.length, 1);
	});

	it("PATCH validates the field types", async () => {
		const created = (await (await postCapture({ text: "patch me" }, "patch-key")).json()) as {
			entry: { id: string };
		};
		const bad = await entryRoute.PATCH(
			request("PATCH", "http://localhost/x", { body: { title: 42 } }),
			withId(created.entry.id),
		);
		assert.equal(bad.status, 400);
	});
});
