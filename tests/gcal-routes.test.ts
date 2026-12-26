/**
 * Segment 12 · task 12.5 — the calendar routes and the settings write.
 *
 * The handlers are driven directly (Request in, Response out), the same way
 * segment 11's route tests do: status reports the connection states; connect
 * takes the key's PATH (never the key) and never returns key material; sync
 * forces a poll and returns counts; DELETE disconnects; the settings route
 * writes `settings.waffle.mirrorRemindersToGcal` and the owner email.
 *
 * Hermetic: LH_DATA_DIR before the first Waffle import, stub Google only.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { exportPKCS8, generateKeyPair } from "jose";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-gcal-routes-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { startGcalStub } = await import("./gcal-stub.ts");
const client = await import("../src/server/waffle/gcal/client.ts");
const sync = await import("../src/server/waffle/gcal/sync.ts");
const tasks = await import("../src/server/waffle/tasks.ts");
const statusRoute = await import("../app/api/waffle/calendar/status/route.ts");
const connectRoute = await import("../app/api/waffle/calendar/connect/route.ts");
const syncRoute = await import("../app/api/waffle/calendar/sync/route.ts");
const settingsRoute = await import("../app/api/waffle/calendar/settings/route.ts");
const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest } = await import("../src/server/waffle/db.ts");
const { readSettings } = await import("../src/store/settings.ts");
const { resolveWaffle } = await import("../src/core/settings.ts");

type Stub = Awaited<ReturnType<typeof startGcalStub>>;
type CalendarStatusBody = {
	status: string;
	calendarId: string | null;
	error: string | null;
	lastPollAt: string | null;
	calendarName: string | null;
	mirrorReminders: boolean;
	ownerEmail: string | null;
};
let stub: Stub;
let keyPath: string;
let keyText: string;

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

function request(
	method: string,
	url: string,
	body?: unknown,
): Request {
	const headers: Record<string, string> = {};
	if (body !== undefined) headers["content-type"] = "application/json";
	return new Request(url, {
		method,
		headers,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

async function status(): Promise<CalendarStatusBody> {
	const response = await statusRoute.GET();
	assert.equal(response.status, 200);
	return (await response.json()) as CalendarStatusBody;
}

before(async () => {
	const { privateKey } = await generateKeyPair("RS256", { extractable: true });
	const pem = await exportPKCS8(privateKey);
	keyText = JSON.stringify({
		type: "service_account",
		client_email: "waffle-bot@waffle-test.iam.gserviceaccount.com",
		private_key: pem,
	});
	keyPath = path.join(DATA_DIR, "service-account.json");
	fs.writeFileSync(keyPath, keyText);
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

describe("GET /api/waffle/calendar/status", () => {
	it("reports disconnected before anything is configured", async () => {
		const body = await status();
		assert.equal(body.status, "disconnected");
		assert.equal(body.calendarId, null);
		assert.equal(body.error, null);
		assert.equal(body.lastPollAt, null);
		assert.equal(body.calendarName, null);
		assert.equal(body.mirrorReminders, true);
		assert.equal(body.ownerEmail, null);
	});

	it("reports error after a malformed key, then connected after a valid one", async () => {
		const broken = path.join(DATA_DIR, "broken.json");
		fs.writeFileSync(broken, '{"client_email": "nope"');
		await connectRoute.POST(request("POST", "http://localhost/api/waffle/calendar/connect", { keyPath: broken }));
		const failed = await status();
		assert.equal(failed.status, "error");
		assert.ok(failed.error);
		assert.ok(!failed.error!.includes("nope"));

		const connected = await connectRoute.POST(
			request("POST", "http://localhost/api/waffle/calendar/connect", {
				keyPath,
				ownerEmail: "owner@example.com",
			}),
		);
		assert.equal(connected.status, 200);
		const state = (await connected.json()) as { status: string };
		assert.equal(state.status, "connected");
		const body = await status();
		assert.equal(body.status, "connected");
		assert.equal(body.calendarName, "Waffle");
		assert.ok(body.calendarId);
		assert.equal(body.ownerEmail, "owner@example.com");
	});
});

describe("POST/DELETE /api/waffle/calendar/connect", () => {
	it("rejects a missing keyPath with 400", async () => {
		const response = await connectRoute.POST(
			request("POST", "http://localhost/api/waffle/calendar/connect", {}),
		);
		assert.equal(response.status, 400);
	});

	it("rejects a non-email ownerEmail with 400", async () => {
		const response = await connectRoute.POST(
			request("POST", "http://localhost/api/waffle/calendar/connect", {
				keyPath,
				ownerEmail: "not-an-email",
			}),
		);
		assert.equal(response.status, 400);
	});

	it("connects with the key path, saves the owner email and never returns key material", async () => {
		const response = await connectRoute.POST(
			request("POST", "http://localhost/api/waffle/calendar/connect", {
				keyPath,
				ownerEmail: "owner@example.com",
			}),
		);
		assert.equal(response.status, 200);
		const text = await response.text();
		assert.equal(text.includes("PRIVATE KEY"), false);
		assert.equal(text.includes(keyText), false);
		const body = JSON.parse(text) as { status: string; calendarId: string | null };
		assert.equal(body.status, "connected");
		assert.ok(body.calendarId);
		assert.equal(resolveWaffle(readSettings()).gcalOwnerEmail, "owner@example.com");
		assert.equal(stub.aclRules[0]?.scope.value, "owner@example.com");
		assert.equal(stub.calendars.size, 1);
	});

	it("DELETE disconnects but keeps the calendar", async () => {
		await connectRoute.POST(
			request("POST", "http://localhost/api/waffle/calendar/connect", {
				keyPath,
				ownerEmail: "owner@example.com",
			}),
		);
		const before = await status();
		const response = await connectRoute.DELETE();
		assert.equal(response.status, 200);
		const body = (await response.json()) as { status: string; calendarId: string | null };
		assert.equal(body.status, "disconnected");
		assert.equal(body.calendarId, before.calendarId);
		assert.equal(client.cachedAccessToken(), null);
		assert.equal(stub.calendars.size, 1);
	});
});

describe("POST /api/waffle/calendar/sync", () => {
	it("returns zero counts when nothing is connected", async () => {
		const response = await syncRoute.POST();
		assert.equal(response.status, 200);
		const body = (await response.json()) as { applied: number; conflicts: number; status: string };
		assert.equal(body.applied, 0);
		assert.equal(body.conflicts, 0);
		assert.equal(body.status, "disconnected");
	});

	it("forces a push+poll and returns the counts and a last poll", async () => {
		await connectRoute.POST(
			request("POST", "http://localhost/api/waffle/calendar/connect", {
				keyPath,
				ownerEmail: "owner@example.com",
			}),
		);
		tasks.createTask({
			title: "Route sync",
			dueAt: DUE,
			dueHasTime: true,
			dueTimezone: "Asia/Kuala_Lumpur",
		});
		const first = await syncRoute.POST();
		assert.equal(first.status, 200);
		const firstBody = (await first.json()) as { applied: number; conflicts: number; status: string; lastPollAt: string | null };
		assert.equal(firstBody.applied, 0);
		assert.equal(firstBody.conflicts, 0);
		assert.equal(firstBody.status, "connected");
		assert.ok(firstBody.lastPollAt);
		assert.equal(stub.events.size, 1);

		const event = [...stub.events.values()][0]!;
		stub.setClock("2026-12-01T00:00:00.000Z");
		stub.patchEvent(event.id, {
			start: { dateTime: "2026-12-05T09:00:00.000Z", timeZone: "Asia/Kuala_Lumpur" },
			end: { dateTime: "2026-12-05T09:30:00.000Z", timeZone: "Asia/Kuala_Lumpur" },
		});
		const second = await syncRoute.POST();
		const secondBody = (await second.json()) as { applied: number; conflicts: number };
		assert.equal(secondBody.applied, 1);
		assert.equal(secondBody.conflicts, 0);
	});
});

describe("PATCH /api/waffle/calendar/settings", () => {
	it("writes the mirror-reminders toggle into settings.waffle", async () => {
		const response = await settingsRoute.PATCH(
			request("PATCH", "http://localhost/api/waffle/calendar/settings", {
				mirrorRemindersToGcal: false,
			}),
		);
		assert.equal(response.status, 200);
		assert.equal(resolveWaffle(readSettings()).mirrorRemindersToGcal, false);
		assert.equal((await status()).mirrorReminders, false);
		const restored = await settingsRoute.PATCH(
			request("PATCH", "http://localhost/api/waffle/calendar/settings", {
				mirrorRemindersToGcal: true,
			}),
		);
		assert.equal(restored.status, 200);
		assert.equal(resolveWaffle(readSettings()).mirrorRemindersToGcal, true);
	});

	it("writes the owner email and rejects a bad type", async () => {
		const saved = await settingsRoute.PATCH(
			request("PATCH", "http://localhost/api/waffle/calendar/settings", {
				ownerEmail: "owner@example.com",
			}),
		);
		assert.equal(saved.status, 200);
		assert.equal(resolveWaffle(readSettings()).gcalOwnerEmail, "owner@example.com");
		const badToggle = await settingsRoute.PATCH(
			request("PATCH", "http://localhost/api/waffle/calendar/settings", {
				mirrorRemindersToGcal: "yes",
			}),
		);
		assert.equal(badToggle.status, 400);
		const badEmail = await settingsRoute.PATCH(
			request("PATCH", "http://localhost/api/waffle/calendar/settings", { ownerEmail: 42 }),
		);
		assert.equal(badEmail.status, 400);
		const empty = await settingsRoute.PATCH(
			request("PATCH", "http://localhost/api/waffle/calendar/settings", {}),
		);
		assert.equal(empty.status, 400);
	});
});
