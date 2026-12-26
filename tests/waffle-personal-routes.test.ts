/**
 * The Personal tracker's HTTP routes, driven directly (Request in, Response
 * out) like the task-route tests. Pinned: the whole lifecycle is drivable
 * over HTTP, every POST requires an Idempotency-Key (400 without), wrong
 * types are 400, an unknown id is 404, and an idempotent replay returns the
 * first result without writing twice. Hermetic: LH_DATA_DIR before the first
 * import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-personal-routes-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");

const listRoute = await import("../app/api/waffle/personal/route.ts");
const itemsRoute = await import("../app/api/waffle/personal/items/route.ts");
const itemRoute = await import("../app/api/waffle/personal/items/[id]/route.ts");
const doneRoute = await import("../app/api/waffle/personal/items/[id]/done/route.ts");
const eventRoute = await import("../app/api/waffle/personal/events/[id]/route.ts");

const BASE = "http://localhost/api/waffle/personal";
/** Fixed future clock: 10:00 KL, 1 March 2027. */
const AT = "2027-03-01T02:00:00.000Z";
const DONE_AT = "2027-03-01T02:30:00.000Z";

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
	fs.rmSync(SETTINGS_FILE, { force: true });
}

beforeEach(freshDb);

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function request(
	method: string,
	url: string,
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

type IdHandler = (
	req: Request,
	context: { params: Promise<{ id: string }> },
) => Promise<Response>;

let keyCounter = 0;

function post(handler: (req: Request) => Promise<Response>, body: unknown, key = `k-${keyCounter++}`) {
	return handler(
		request("POST", BASE, {
			body,
			headers: { "idempotency-key": key, "x-lh-device-id": "device-routes" },
		}),
	);
}

function postId(handler: IdHandler, url: string, body: unknown = {}, key = `k-${keyCounter++}`) {
	const id = /\/(?:items|events)\/([^/]+)/.exec(new URL(url).pathname)?.[1] ?? "";
	return handler(
		request("POST", url, {
			body,
			headers: { "idempotency-key": key, "x-lh-device-id": "device-routes" },
		}),
		{ params: Promise.resolve({ id }) },
	);
}

interface ItemBody {
	id: string;
	name: string;
	kind: string;
	intervalDays: number | null;
	remind: boolean;
	remindHour: number;
	lastDoneAt: string | null;
	doneCount: number;
	nextRemindAt: string | null;
	archivedAt: string | null;
}

interface DoneBody {
	item: ItemBody;
	event: { id: string; itemId: string; doneAt: string };
}

function count(table: "personal_items" | "personal_events"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

describe("the lifecycle over HTTP", () => {
	it("list → create → done → detail → undo → patch → archive → delete", async () => {
		const empty = await listRoute.GET(request("GET", BASE));
		assert.equal(empty.status, 200);
		assert.deepEqual(await empty.json(), []);

		const createdResponse = await post(
			itemsRoute.POST,
			{ name: "Water plants", kind: "periodic", intervalDays: 7, note: "west window" },
			"create-1",
		);
		assert.equal(createdResponse.status, 200);
		const created = (await createdResponse.json()) as ItemBody;
		assert.equal(created.name, "Water plants");
		assert.equal(created.remind, true);
		assert.equal(created.remindHour, 9);
		assert.equal(created.nextRemindAt, null);

		const doneResponse = await postId(
			doneRoute.POST,
			`${BASE}/items/${created.id}/done`,
			{ at: DONE_AT, note: "done it" },
			"done-1",
		);
		assert.equal(doneResponse.status, 200);
		const done = (await doneResponse.json()) as DoneBody;
		assert.equal(done.item.lastDoneAt, DONE_AT);
		assert.equal(done.item.doneCount, 1);
		assert.match(done.item.nextRemindAt ?? "", /^2027-03-08T01:00:00\.000Z$/);

		const detailResponse = await itemRoute.GET(
			request("GET", `${BASE}/items/${created.id}`),
			withId(created.id),
		);
		assert.equal(detailResponse.status, 200);
		const detail = (await detailResponse.json()) as {
			item: ItemBody;
			events: { id: string; note: string | null }[];
		};
		assert.equal(detail.item.id, created.id);
		assert.equal(detail.events.length, 1);
		assert.equal(detail.events[0]?.id, done.event.id);
		assert.equal(detail.events[0]?.note, "done it");

		const undoResponse = await eventRoute.DELETE(
			request("DELETE", `${BASE}/events/${done.event.id}`),
			withId(done.event.id),
		);
		assert.equal(undoResponse.status, 200);
		const undone = (await undoResponse.json()) as ItemBody;
		assert.equal(undone.lastDoneAt, null);
		assert.equal(undone.nextRemindAt, null);

		const patchedResponse = await itemRoute.PATCH(
			request("PATCH", `${BASE}/items/${created.id}`, {
				body: { name: "Plant care", remindHour: 7, kind: "elapsed" },
				headers: { "idempotency-key": "patch-1" },
			}),
			withId(created.id),
		);
		assert.equal(patchedResponse.status, 200);
		const patched = (await patchedResponse.json()) as ItemBody;
		assert.equal(patched.name, "Plant care");
		assert.equal(patched.remindHour, 7);
		assert.equal(patched.kind, "elapsed");
		assert.equal(patched.intervalDays, null);

		const archivedResponse = await itemRoute.PATCH(
			request("PATCH", `${BASE}/items/${created.id}`, { body: { archived: true } }),
			withId(created.id),
		);
		assert.equal(archivedResponse.status, 200);
		assert.notEqual(((await archivedResponse.json()) as ItemBody).archivedAt, null);

		const active = (await (await listRoute.GET(request("GET", BASE))).json()) as ItemBody[];
		assert.deepEqual(active, []);
		const all = (await (
			await listRoute.GET(request("GET", `${BASE}?includeArchived=1`))
		).json()) as ItemBody[];
		assert.equal(all.length, 1);

		const deleted = await itemRoute.DELETE(
			request("DELETE", `${BASE}/items/${created.id}`),
			withId(created.id),
		);
		assert.equal(deleted.status, 204);
		assert.equal(
			(await itemRoute.GET(request("GET", `${BASE}/items/${created.id}`), withId(created.id))).status,
			404,
		);
	});
});

describe("validation and not-found", () => {
	it("requires Idempotency-Key on every POST", async () => {
		assert.equal((await itemsRoute.POST(request("POST", BASE, { body: { name: "x", kind: "elapsed" } }))).status, 400);
		assert.equal(
			(await doneRoute.POST(request("POST", BASE, { body: {} }), withId("x"))).status,
			400,
		);
	});

	it("rejects wrong types", async () => {
		assert.equal((await post(itemsRoute.POST, { name: 7, kind: "elapsed" })).status, 400);
		assert.equal((await post(itemsRoute.POST, { name: "x", kind: 7 })).status, 400);
		assert.equal((await post(itemsRoute.POST, { name: "x", kind: "weekly" })).status, 400);
		assert.equal(
			(await post(itemsRoute.POST, { name: "x", kind: "periodic", intervalDays: "7" })).status,
			400,
		);
		assert.equal(
			(await post(itemsRoute.POST, { name: "x", kind: "periodic", intervalDays: 7, remind: "yes" }))
				.status,
			400,
		);
		assert.equal(
			(await post(itemsRoute.POST, { name: "x", kind: "periodic", intervalDays: 7, remindHour: "9" }))
				.status,
			400,
		);
		assert.equal(
			(await post(itemsRoute.POST, { name: "x", kind: "periodic", intervalDays: 0 })).status,
			400,
		);
	});

	it("404s on an unknown id for every resource", async () => {
		assert.equal((await itemRoute.GET(request("GET", `${BASE}/items/x`), withId("x"))).status, 404);
		assert.equal(
			(await itemRoute.PATCH(request("PATCH", `${BASE}/items/x`, { body: { name: "y" } }), withId("x")))
				.status,
			404,
		);
		assert.equal((await itemRoute.DELETE(request("DELETE", `${BASE}/items/x`), withId("x"))).status, 404);
		assert.equal(
			(await postId(doneRoute.POST, `${BASE}/items/x/done`)).status,
			404,
		);
		assert.equal(
			(await eventRoute.DELETE(request("DELETE", `${BASE}/events/x`), withId("x"))).status,
			404,
		);
	});

	it("rejects malformed query strings and body shapes", async () => {
		assert.equal((await listRoute.GET(request("GET", `${BASE}?includeArchived=maybe`))).status, 400);
		const created = (await (
			await post(itemsRoute.POST, { name: "x", kind: "periodic", intervalDays: 7 })
		).json()) as ItemBody;
		assert.equal(
			(await itemRoute.GET(request("GET", `${BASE}/items/${created.id}?limit=0`), withId(created.id)))
				.status,
			400,
		);
		assert.equal(
			(await itemRoute.PATCH(
				request("PATCH", `${BASE}/items/${created.id}`, { body: { remindHour: "nine" } }),
				withId(created.id),
			)).status,
			400,
		);
		assert.equal(
			(await postId(doneRoute.POST, `${BASE}/items/${created.id}/done`, { at: "not-an-instant" }))
				.status,
			400,
		);
	});
});

describe("bodyless check-ins", () => {
	it("accepts content-type: application/json with no body", async () => {
		const created = (await (
			await post(itemsRoute.POST, { name: "Plants", kind: "periodic", intervalDays: 7 })
		).json()) as ItemBody;
		const response = await doneRoute.POST(
			request("POST", `${BASE}/items/${created.id}/done`, {
				headers: { "content-type": "application/json", "idempotency-key": "blank-json" },
			}),
			withId(created.id),
		);
		assert.equal(response.status, 200);
		const body = (await response.json()) as DoneBody;
		assert.equal(body.item.doneCount, 1);
		assert.notEqual(body.item.lastDoneAt, null);
		assert.equal(count("personal_events"), 1);
	});

	it("accepts no content-type and no body", async () => {
		const created = (await (
			await post(itemsRoute.POST, { name: "Plants", kind: "periodic", intervalDays: 7 })
		).json()) as ItemBody;
		const response = await doneRoute.POST(
			request("POST", `${BASE}/items/${created.id}/done`, {
				headers: { "idempotency-key": "blank-none" },
			}),
			withId(created.id),
		);
		assert.equal(response.status, 200);
		const body = (await response.json()) as DoneBody;
		assert.equal(body.item.doneCount, 1);
		assert.equal(count("personal_events"), 1);
	});
});

describe("idempotency", () => {
	it("replays the first result and writes nothing twice", async () => {
		const body = { name: "Once", kind: "periodic", intervalDays: 7 };
		const first = (await (await post(itemsRoute.POST, body, "i-create")).json()) as ItemBody;
		const replay = (await (await post(itemsRoute.POST, body, "i-create")).json()) as ItemBody;
		assert.equal(replay.id, first.id);
		assert.equal(count("personal_items"), 1);

		const doneBody = { at: AT };
		const done = (await (
			await postId(doneRoute.POST, `${BASE}/items/${first.id}/done`, doneBody, "i-done")
		).json()) as DoneBody;
		const doneReplay = (await (
			await postId(doneRoute.POST, `${BASE}/items/${first.id}/done`, doneBody, "i-done")
		).json()) as DoneBody;
		assert.deepEqual(doneReplay, done);
		assert.equal(count("personal_events"), 1);
	});
});
