/**
 * Segment 12 · task 12.4 — completion, deletion, offline tolerance.
 *
 * The brief's Step 1 list, both directions:
 *  - completing a one-off task deletes its event;
 *  - completing ONE instance of a recurring task deletes that instance
 *    (the EXDATE) and leaves the series standing;
 *  - a task deleted while Google was unreachable is deleted on the next
 *    successful push;
 *  - an event that survives while the app is offline does not resurrect a
 *    due date the user cleared locally (and the stale event is then
 *    deleted, not adopted).
 *
 * The "offline" leg points the endpoint seam at a closed loopback port; no
 * request ever leaves the machine.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { exportPKCS8, generateKeyPair } from "jose";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-gcal-completion-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { startGcalStub } = await import("./gcal-stub.ts");
const client = await import("../src/server/waffle/gcal/client.ts");
const auth = await import("../src/server/waffle/gcal/auth.ts");
const sync = await import("../src/server/waffle/gcal/sync.ts");
const tasks = await import("../src/server/waffle/tasks.ts");
const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { writeSettings } = await import("../src/store/settings.ts");

type Stub = Awaited<ReturnType<typeof startGcalStub>>;
type CreateTaskInput = Parameters<typeof tasks.createTask>[0];
type TaskDetail = ReturnType<typeof tasks.createTask>;
let stub: Stub;
let keyPath: string;

const DUE = "2026-11-05T09:00:00.000Z";
const NEXT = "2026-11-06T09:00:00.000Z";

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

async function connect(): Promise<void> {
	writeSettings({ version: 1, waffle: { gcalOwnerEmail: "owner@example.com" } });
	const state = await auth.connectServiceAccount(keyPath);
	assert.equal(state.status, "connected", state.error ?? undefined);
}

function dueTask(overrides: Partial<CreateTaskInput> = {}): TaskDetail {
	return tasks.createTask({
		title: "Hand in the lab report",
		dueAt: DUE,
		dueHasTime: true,
		dueTimezone: "Asia/Kuala_Lumpur",
		// The gcal dirty check compares `updated_at`; a wall-clock creation time
		// makes the test rot once the real clock passes the completion's `now`.
		now: new Date("2026-11-01T00:00:00.000Z"),
		...overrides,
	});
}

function goOffline(): void {
	client.setGcalEndpointsForTest({
		apiBase: "http://127.0.0.1:1/calendar/v3",
		tokenUrl: stub.tokenUrl,
		retryBaseMs: 1,
	});
}

function goOnline(): void {
	client.setGcalEndpointsForTest({ apiBase: stub.apiBase, tokenUrl: stub.tokenUrl, retryBaseMs: 1 });
}

function mirrorRows(): { event_id: string; task_id: string | null; raw: string }[] {
	return waffleDb()
		.prepare("SELECT event_id, task_id, raw FROM gcal_events")
		.all() as unknown as { event_id: string; task_id: string | null; raw: string }[];
}

function exdatesOf(raw: string): string[] {
	const parsed = JSON.parse(raw) as { exdates?: string[] };
	return parsed.exdates ?? [];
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

describe("completion", () => {
	it("completing a one-off task deletes its event", async () => {
		await connect();
		const task = dueTask();
		await sync.flushGcalQueue();
		const event = [...stub.events.values()][0]!;
		tasks.completeTask(task.id, { now: new Date("2026-11-05T10:00:00.000Z") });
		await sync.flushGcalQueue();
		assert.equal(stub.events.get(event.id)?.status, "cancelled");
		assert.equal(mirrorRows().length, 0);
		assert.equal(tasks.getTask(task.id)?.dueAt, DUE, "the task itself is kept");
	});

	it("completing one instance deletes that instance and leaves the series", async () => {
		await connect();
		const task = dueTask({ recurrenceRule: "FREQ=DAILY", recurrenceMode: "fixed" });
		await sync.flushGcalQueue();
		const event = [...stub.events.values()][0]!;
		assert.deepEqual(event.recurrence, ["RRULE:FREQ=DAILY"]);

		tasks.completeTask(task.id, { now: new Date("2026-11-05T10:00:00.000Z") });
		assert.equal(tasks.getTask(task.id)?.dueAt, NEXT);
		await sync.flushGcalQueue();

		assert.deepEqual(stub.deletedInstances, [{ eventId: event.id, originalStart: DUE }]);
		assert.equal(stub.events.get(event.id)?.status, "confirmed", "the series still exists");
		assert.deepEqual(stub.events.get(event.id)?.recurrence, ["RRULE:FREQ=DAILY"]);
		assert.equal(stub.events.get(event.id)?.start?.dateTime, NEXT, "the series moved to the next occurrence");
		const rows = mirrorRows();
		assert.equal(rows.length, 1, "one mirror row, not N");
		assert.deepEqual(exdatesOf(rows[0]!.raw), [DUE]);
	});

	it("never deletes the same completed instance twice", async () => {
		await connect();
		const task = dueTask({ recurrenceRule: "FREQ=DAILY", recurrenceMode: "fixed" });
		await sync.flushGcalQueue();
		const event = [...stub.events.values()][0]!;
		tasks.completeTask(task.id, { now: new Date("2026-11-05T10:00:00.000Z") });
		await sync.flushGcalQueue();
		tasks.completeTask(task.id, { now: new Date("2026-11-06T10:00:00.000Z") });
		assert.equal(tasks.getTask(task.id)?.dueAt, "2026-11-07T09:00:00.000Z");
		await sync.flushGcalQueue();
		assert.deepEqual(stub.deletedInstances, [
			{ eventId: event.id, originalStart: DUE },
			{ eventId: event.id, originalStart: NEXT },
		]);
		const rows = mirrorRows();
		assert.deepEqual(exdatesOf(rows[0]!.raw), [DUE, NEXT]);
	});
});

describe("offline tolerance", () => {
	it("deletes a task's event on the next successful push after Google was unreachable", async () => {
		await connect();
		const task = dueTask();
		await sync.flushGcalQueue();
		const event = [...stub.events.values()][0]!;

		goOffline();
		tasks.deleteTask(task.id);
		await assert.rejects(sync.flushGcalQueue());
		assert.equal(auth.gcalState().status, "error");
		assert.equal(stub.events.get(event.id)?.status, "confirmed", "the delete did not reach Google");
		assert.equal(mirrorRows().length, 1, "the ledger row is kept for the retry");

		goOnline();
		await sync.flushGcalQueue();
		assert.equal(stub.events.get(event.id)?.status, "cancelled");
		assert.equal(mirrorRows().length, 0, "the retry cleared the ledger");
		assert.equal(auth.gcalState().status, "error", "a successful push does not lie about the last poll");
		await sync.pollGcal(new Date("2026-11-02T00:00:00.000Z"));
		assert.equal(auth.gcalState().status, "connected");
	});

	it("does not resurrect a locally cleared due date from a stale event", async () => {
		await connect();
		const task = dueTask();
		await sync.flushGcalQueue();
		await sync.pollGcal(new Date("2026-11-01T09:00:00.000Z"));
		const event = [...stub.events.values()][0]!;

		goOffline();
		tasks.updateTask(
			task.id,
			{ dueAt: null, dueHasTime: false, dueTimezone: null },
			{ now: new Date("2026-11-02T10:00:00.000Z") },
		);
		await assert.rejects(sync.flushGcalQueue());
		assert.equal(tasks.getTask(task.id)?.dueAt, null);

		// A full resync now returns the stale event the offline push could not
		// delete. The local clear wins: the due stays null and the event is
		// queued for deletion, never adopted.
		goOnline();
		stub.expireNextSyncToken();
		const counts = await sync.pollGcal(new Date("2026-11-03T00:00:00.000Z"));
		assert.deepEqual(counts, { applied: 0, conflicts: 0 });
		assert.equal(tasks.getTask(task.id)?.dueAt, null);
		await sync.flushGcalQueue();
		assert.equal(stub.events.get(event.id)?.status, "cancelled");
		assert.equal(mirrorRows().length, 0);
	});
});
