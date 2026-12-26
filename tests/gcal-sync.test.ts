/**
 * Segment 12 · task 12.3 — push and pull against the loopback Google stub.
 *
 * The brief's Step 1 list: a create is a POST; a patch is a PATCH with the
 * stored etag; a deleted event clears `due_at` and logs a conflict-free
 * activity row; a moved event updates `due_at`; both sides changed → the
 * newer timestamp wins and a `conflict` activity row is written; a 410
 * triggers a full resync. Plus the transport rules: syncToken pagination,
 * exponential backoff on 429, and the 2 s per-task coalescer.
 *
 * Hermetic: LH_DATA_DIR before the first Waffle import; every call goes to
 * tests/gcal-stub.ts, never Google.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { exportPKCS8, generateKeyPair } from "jose";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-gcal-sync-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { startGcalStub } = await import("./gcal-stub.ts");
const client = await import("../src/server/waffle/gcal/client.ts");
const auth = await import("../src/server/waffle/gcal/auth.ts");
const sync = await import("../src/server/waffle/gcal/sync.ts");
const tasks = await import("../src/server/waffle/tasks.ts");
const projects = await import("../src/server/waffle/projects.ts");
const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { updateGcalSettings } = await import("../src/server/waffle/gcal/settings.ts");

type Stub = Awaited<ReturnType<typeof startGcalStub>>;
let stub: Stub;
let keyPath: string;

const DUE = "2026-11-05T09:00:00.000Z";

function freshDb(): void {
	sync.stopGcal();
	sync.setGcalTimingsForTest(null);
	client.clearAccessToken();
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
	fs.rmSync(SETTINGS_FILE, { force: true });
}

async function connect(): Promise<string> {
	writeSettings({ version: 1, waffle: { gcalOwnerEmail: "owner@example.com" } });
	const state = await auth.connectServiceAccount(keyPath);
	assert.equal(state.status, "connected", state.error ?? undefined);
	return state.calendarId as string;
}

type CreateTaskInput = Parameters<typeof tasks.createTask>[0];

function dueTask(overrides: Partial<CreateTaskInput> = {}): ReturnType<typeof tasks.createTask> {
	return tasks.createTask({
		title: "Draft the methods chapter",
		dueAt: DUE,
		dueHasTime: true,
		dueTimezone: "Asia/Kuala_Lumpur",
		...overrides,
	});
}

function mirrorRows(): { event_id: string; task_id: string | null; etag: string | null; updated: string | null }[] {
	return waffleDb()
		.prepare("SELECT event_id, task_id, etag, updated FROM gcal_events")
		.all() as unknown as { event_id: string; task_id: string | null; etag: string | null; updated: string | null }[];
}

function activityRows(kind: string): { entity_id: string; payload: string }[] {
	return waffleDb()
		.prepare("SELECT entity_id, payload FROM activity WHERE kind = ?")
		.all(kind) as unknown as { entity_id: string; payload: string }[];
}

function eventRequests(method: string): typeof stub.requests {
	return stub.requests.filter((request) => request.method === method && /\/events(\/|$)/.test(request.path));
}

before(async () => {
	const { privateKey } = await generateKeyPair("RS256", { extractable: true });
	const pem = await exportPKCS8(privateKey);
	keyPath = path.join(DATA_DIR, "service-account.json");
	fs.writeFileSync(
		keyPath,
		JSON.stringify({
			type: "service_account",
			client_email: "waffle-bot@waffle-test.iam.gserviceaccount.com",
			private_key: pem,
		}),
	);
});

beforeEach(async () => {
	freshDb();
	stub = await startGcalStub();
	client.setGcalEndpointsForTest({ apiBase: stub.apiBase, tokenUrl: stub.tokenUrl, retryBaseMs: 1 });
});

afterEach(async () => {
	sync.stopGcal();
	await stub?.close();
});

after(() => {
	client.setGcalEndpointsForTest(null);
	sync.stopGcal();
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

describe("push", () => {
	it("creates one event and stores the returned etag and updated", async () => {
		const calendarId = await connect();
		const project = projects.createProject({ name: "Thesis", color: "#51b749" });
		const task = dueTask({ projectId: project.id });
		await sync.flushGcalQueue();
		const posts = eventRequests("POST");
		assert.equal(posts.length, 1);
		const event = [...stub.events.values()][0];
		assert.ok(event);
		assert.equal(event.summary, "[Thesis] Draft the methods chapter");
		assert.deepEqual(event.extendedProperties?.private, { waffleTaskId: task.id, waffleKind: "task" });
		const rows = mirrorRows();
		assert.equal(rows.length, 1);
		assert.equal(rows[0]!.task_id, task.id);
		assert.equal(rows[0]!.etag, event.etag);
		assert.equal(rows[0]!.updated, event.updated);
		assert.equal(stub.calendars.get(calendarId)?.summary, "Waffle");
	});

	it("patches with the stored etag and updates the event body", async () => {
		await connect();
		const task = dueTask();
		await sync.flushGcalQueue();
		const event = [...stub.events.values()][0]!;
		const etag = event.etag;
		stub.requests.length = 0;
		tasks.updateTask(task.id, { notes: "New note from the drawer." }, { now: new Date(Date.now() + 60_000) });
		await sync.flushGcalQueue();
		const patches = eventRequests("PATCH");
		assert.equal(patches.length, 1);
		assert.equal(patches[0]!.headers["if-match"], etag);
		assert.match(String(stub.events.get(event.id)?.description), /New note from the drawer\./);
	});

	it("deletes the event when the task is completed", async () => {
		await connect();
		const task = dueTask();
		await sync.flushGcalQueue();
		assert.equal(stub.events.size, 1);
		tasks.completeTask(task.id, { now: new Date(Date.now() + 60_000) });
		await sync.flushGcalQueue();
		assert.equal(eventRequests("DELETE").length, 1);
		assert.equal(mirrorRows().length, 0);
		assert.equal([...stub.events.values()][0]?.status, "cancelled");
	});

	it("retries a 429 with the exponential backoff budget", async () => {
		const calendarId = await connect();
		stub.setFailures("POST", 429, 1);
		dueTask();
		stub.requests.length = 0;
		await sync.flushGcalQueue();
		const posts = eventRequests("POST");
		assert.equal(posts.length, 2, "one 429 then one success");
		assert.ok(decodeURIComponent(posts[0]!.path).includes(calendarId));
		assert.equal(auth.gcalState().status, "connected");
	});

	it("stops after five attempts and records gcal_state.error", async () => {
		await connect();
		stub.setFailures("POST", 429, 10);
		dueTask();
		await assert.rejects(sync.flushGcalQueue());
		assert.equal(eventRequests("POST").length, client.GCAL_MAX_ATTEMPTS);
		assert.equal(auth.gcalState().status, "error");
		assert.match(auth.gcalState().error ?? "", /HTTP 429/);
	});

	it("drops event reminders when mirroring is off and restores them when it is on", async () => {
		await connect();
		const task = dueTask();
		await sync.flushGcalQueue();
		const event = [...stub.events.values()][0]!;
		// The R1 automatic reminder (30 min before) is mirrored by default.
		assert.equal(event.reminders?.overrides?.length, 1);
		updateGcalSettings({ mirrorRemindersToGcal: false });
		tasks.updateTask(task.id, { notes: "toggle off" }, { now: new Date(Date.now() + 60_000) });
		await sync.flushGcalQueue();
		assert.deepEqual(stub.events.get(event.id)?.reminders, { useDefault: false, overrides: [] });
		updateGcalSettings({ mirrorRemindersToGcal: true });
		tasks.updateTask(task.id, { notes: "toggle on" }, { now: new Date(Date.now() + 120_000) });
		await sync.flushGcalQueue();
		assert.equal(stub.events.get(event.id)?.reminders?.overrides?.length, 1);
	});

	it("coalesces repeated enqueues for one task into one create after the debounce", async () => {
		await connect();
		const task = dueTask();
		sync.setGcalTimingsForTest({ pushDebounceMs: 20 });
		sync.enqueueGcalWrite(task.id);
		sync.enqueueGcalWrite(task.id);
		sync.enqueueGcalWrite(task.id);
		await new Promise((resolve) => setTimeout(resolve, 120));
		assert.equal(eventRequests("POST").length, 1);
		assert.equal(stub.events.size, 1);
	});
});

describe("single flight", () => {
	it("serializes two concurrent flushes into one insert and one mirror row", async () => {
		await connect();
		const task = dueTask();
		// Hold the insert open so, without serialization, both flushes would
		// read "no mirror row" before either writes one.
		stub.setInsertDelay(80);
		stub.requests.length = 0;
		await Promise.all([sync.flushGcalQueue(), sync.flushGcalQueue()]);
		assert.equal(eventRequests("POST").length, 1, "Google received exactly one insert");
		const rows = mirrorRows();
		assert.equal(rows.length, 1, "the ledger has exactly one row for the task");
		assert.equal(rows[0]!.task_id, task.id);
	});

	it("serializes two concurrent syncGcalNow units into one insert and one mirror row", async () => {
		await connect();
		const task = dueTask();
		stub.setInsertDelay(80);
		stub.requests.length = 0;
		await Promise.all([sync.syncGcalNow(), sync.syncGcalNow()]);
		assert.equal(eventRequests("POST").length, 1, "Google received exactly one insert");
		const rows = mirrorRows();
		assert.equal(rows.length, 1, "the ledger has exactly one row for the task");
		assert.equal(rows[0]!.task_id, task.id);
	});

	it("a failed run does not poison the chain for the next run", async () => {
		await connect();
		const task = dueTask();
		// 400 is not retried: the first flush rejects, the second must still run.
		stub.setFailures("POST", 400, 1);
		await assert.rejects(sync.flushGcalQueue());
		await sync.flushGcalQueue();
		assert.equal(stub.events.size, 1, "the retry created the event");
		const rows = mirrorRows();
		assert.equal(rows.length, 1);
		assert.equal(rows[0]!.task_id, task.id);
	});
});

describe("boot wiring", () => {
	it("startGcal turns a local write into a push and an immediate pull", async () => {
		await connect();
		sync.setGcalTimingsForTest({ pushDebounceMs: 50, pollIntervalMs: 60_000 });
		sync.startGcal();
		dueTask({ title: "From the event bus" });
		await new Promise((resolve) => setTimeout(resolve, 400));
		assert.equal(stub.events.size, 1);
		assert.equal([...stub.events.values()][0]?.summary, "[Inbox] From the event bus");
		assert.ok(auth.readGcalStateRow().lastPollAt);
		sync.stopGcal();
	});
});

describe("pull", () => {
	async function primed(): Promise<{ taskId: string; eventId: string }> {
		await connect();
		const task = dueTask();
		await sync.flushGcalQueue();
		await sync.pollGcal(new Date("2026-11-01T09:00:00.000Z"));
		const eventId = [...stub.events.keys()][0]!;
		return { taskId: task.id, eventId };
	}

	it("stores the sync token on the first full sync", async () => {
		await primed();
		assert.ok(auth.readGcalStateRow().syncToken);
		assert.ok(auth.readGcalStateRow().lastPollAt);
	});

	it("applies a moved event to the task's due date", async () => {
		const { taskId, eventId } = await primed();
		stub.setClock("2026-12-01T00:00:00.000Z");
		stub.patchEvent(eventId, {
			start: { dateTime: "2026-12-05T09:00:00.000Z", timeZone: "Asia/Kuala_Lumpur" },
			end: { dateTime: "2026-12-05T09:30:00.000Z", timeZone: "Asia/Kuala_Lumpur" },
		});
		const counts = await sync.pollGcal();
		assert.deepEqual(counts, { applied: 1, conflicts: 0 });
		assert.equal(tasks.getTask(taskId)?.dueAt, "2026-12-05T09:00:00.000Z");
		assert.deepEqual(activityRows("conflict"), []);
	});

	it("clears due_at when the event is deleted in Google, keeping the task", async () => {
		const { taskId, eventId } = await primed();
		stub.setClock("2026-12-01T00:00:00.000Z");
		stub.deleteEvent(eventId);
		const counts = await sync.pollGcal();
		assert.equal(counts.applied, 1);
		const task = tasks.getTask(taskId);
		assert.ok(task);
		assert.equal(task.dueAt, null);
		assert.deepEqual(activityRows("gcal.event-deleted").map((row) => row.entity_id), [taskId]);
		assert.deepEqual(activityRows("conflict"), []);
		assert.equal(mirrorRows().length, 0);
	});

	it("lets the newer remote timestamp win and records both sides as a conflict", async () => {
		const { taskId, eventId } = await primed();
		stub.setClock("2030-01-01T00:00:00.000Z");
		stub.patchEvent(eventId, {
			start: { dateTime: "2030-02-01T09:00:00.000Z", timeZone: "Asia/Kuala_Lumpur" },
			end: { dateTime: "2030-02-01T09:30:00.000Z", timeZone: "Asia/Kuala_Lumpur" },
		});
		tasks.updateTask(
			taskId,
			{ dueAt: "2027-02-01T09:00:00.000Z" },
			{ now: new Date("2027-01-01T00:00:00.000Z") },
		);
		const counts = await sync.pollGcal(new Date("2030-06-01T00:00:00.000Z"));
		assert.deepEqual(counts, { applied: 1, conflicts: 1 });
		assert.equal(tasks.getTask(taskId)?.dueAt, "2030-02-01T09:00:00.000Z");
		const conflicts = activityRows("conflict");
		assert.equal(conflicts.length, 1);
		const payload = JSON.parse(conflicts[0]!.payload) as Record<string, unknown>;
		assert.equal(payload.winner, "remote");
		assert.equal(payload.remoteUpdated, "2030-01-01T00:00:01.000Z");
		assert.equal(payload.localUpdated, "2027-01-01T00:00:00.000Z");
	});

	it("keeps the local due when it is newer, then pushes it", async () => {
		const { taskId, eventId } = await primed();
		stub.setClock("2026-11-10T00:00:00.000Z");
		stub.patchEvent(eventId, {
			start: { dateTime: "2026-11-20T09:00:00.000Z", timeZone: "Asia/Kuala_Lumpur" },
			end: { dateTime: "2026-11-20T09:30:00.000Z", timeZone: "Asia/Kuala_Lumpur" },
		});
		tasks.updateTask(
			taskId,
			{ dueAt: "2027-03-01T09:00:00.000Z" },
			{ now: new Date("2027-01-01T00:00:00.000Z") },
		);
		const counts = await sync.pollGcal(new Date("2027-01-02T00:00:00.000Z"));
		assert.deepEqual(counts, { applied: 0, conflicts: 1 });
		assert.equal(tasks.getTask(taskId)?.dueAt, "2027-03-01T09:00:00.000Z");
		const payload = JSON.parse(activityRows("conflict")[0]!.payload) as Record<string, unknown>;
		assert.equal(payload.winner, "local");
		await sync.flushGcalQueue();
		const event = stub.events.get(eventId);
		assert.equal(event?.start?.dateTime, "2027-03-01T09:00:00.000Z");
	});

	it("does a full resync on 410 Gone and re-stores a fresh token", async () => {
		const { eventId } = await primed();
		stub.expireNextSyncToken();
		stub.requests.length = 0;
		const counts = await sync.pollGcal(new Date("2026-11-02T00:00:00.000Z"));
		assert.deepEqual(counts, { applied: 0, conflicts: 0 });
		const lists = stub.requests.filter((request) => request.method === "GET" && request.path.endsWith("/events"));
		assert.equal(lists.length, 2, "the 410 answer plus the full resync");
		assert.ok(lists[0]!.query.get("syncToken"));
		assert.equal(lists[1]!.query.get("syncToken"), null);
		assert.ok(lists[1]!.query.get("timeMin"));
		assert.ok(auth.readGcalStateRow().syncToken);
		assert.ok(auth.readGcalStateRow().lastFullSyncAt);
		assert.ok(stub.events.has(eventId));
	});

	it("a full resync after 410 clears a due whose event vanished while offline", async () => {
		const { taskId, eventId } = await primed();
		stub.deleteEvent(eventId);
		stub.expireNextSyncToken();
		const counts = await sync.pollGcal(new Date("2026-11-02T00:00:00.000Z"));
		assert.equal(counts.applied, 1);
		assert.equal(tasks.getTask(taskId)?.dueAt, null);
		assert.equal(activityRows("gcal.event-deleted").length, 1);
	});

	it("pages through events.list and keeps one sync token", async () => {
		await connect();
		for (const title of ["One", "Two", "Three"]) {
			dueTask({ title });
		}
		await sync.flushGcalQueue();
		assert.equal(stub.events.size, 3);
		stub.setPageSize(2);
		stub.requests.length = 0;
		const counts = await sync.pollGcal(new Date("2026-11-01T09:00:00.000Z"));
		const lists = stub.requests.filter((request) => request.method === "GET" && request.path.endsWith("/events"));
		assert.equal(lists.length, 2);
		assert.ok(lists[0]!.query.get("pageToken") === null);
		assert.ok(lists[1]!.query.get("pageToken"));
		assert.deepEqual(counts, { applied: 0, conflicts: 0 });
		assert.ok(auth.readGcalStateRow().syncToken);
	});
});
