/**
 * Segment 12 · task 12.1 — service-account auth and the Waffle calendar.
 *
 * Against a loopback Google stub (tests/gcal-stub.ts), never the real
 * service: a malformed key becomes an error STATE (never a throw, never an
 * echoed file), a valid key signs an RS256 JWT, exchanges it, creates or
 * reuses the "Waffle" calendar, and shares it to the owner's Gmail as
 * owner. Disconnecting clears the token but keeps the calendar id and the
 * mirrored event rows.
 *
 * Hermetic: LH_DATA_DIR is set before the first Waffle import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { exportPKCS8, generateKeyPair } from "jose";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-gcal-auth-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { startGcalStub } = await import("./gcal-stub.ts");
const { setGcalEndpointsForTest, cachedAccessToken, clearAccessToken } = await import(
	"../src/server/waffle/gcal/client.ts"
);
const auth = await import("../src/server/waffle/gcal/auth.ts");
const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { resolveWaffle } = await import("../src/core/settings.ts");
const { readSettings } = await import("../src/store/settings.ts");

type Stub = Awaited<ReturnType<typeof startGcalStub>>;
let stub: Stub;

const CLIENT_EMAIL = "waffle-bot@waffle-test.iam.gserviceaccount.com";

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
	fs.rmSync(SETTINGS_FILE, { force: true });
}

async function writeKeyFile(overrides: Record<string, unknown> = {}): Promise<string> {
	const { privateKey } = await generateKeyPair("RS256", { extractable: true });
	const pem = await exportPKCS8(privateKey);
	const keyPath = path.join(DATA_DIR, "service-account.json");
	fs.writeFileSync(
		keyPath,
		JSON.stringify({
			type: "service_account",
			project_id: "waffle-test",
			client_email: CLIENT_EMAIL,
			private_key: pem,
			...overrides,
		}),
	);
	return keyPath;
}

function seedOwnerEmail(email = "owner@example.com"): void {
	writeSettings({ version: 1, waffle: { gcalOwnerEmail: email } });
}

beforeEach(async () => {
	freshDb();
	clearAccessToken();
	setGcalEndpointsForTest(null);
	stub = await startGcalStub();
	setGcalEndpointsForTest({ apiBase: stub.apiBase, tokenUrl: stub.tokenUrl, retryBaseMs: 1 });
});

afterEach(async () => {
	await stub?.close();
});

after(async () => {
	setGcalEndpointsForTest(null);
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

describe("connectServiceAccount", () => {
	it("a malformed JSON key file is an error state — no throw, no key echoed", async () => {
		const bad = path.join(DATA_DIR, "broken-key.json");
		fs.writeFileSync(bad, '{"client_email": "secret-should-not-leak"');
		const state = await auth.connectServiceAccount(bad);
		assert.equal(state.status, "error");
		assert.equal(state.calendarId, null);
		assert.ok(state.error);
		assert.ok(!state.error!.includes("secret-should-not-leak"));
		assert.equal(auth.gcalState().status, "error");
		// No token exchange was attempted: the key never left the process.
		assert.equal(stub.requests.length, 0);
	});

	it("a key with the wrong shape is an error state before any network call", async () => {
		const bad = await writeKeyFile({ client_email: "", private_key: "not-a-key" });
		const state = await auth.connectServiceAccount(bad);
		assert.equal(state.status, "error");
		assert.ok(state.error);
		assert.equal(stub.requests.length, 0);
	});

	it("a missing key file is an error state", async () => {
		const state = await auth.connectServiceAccount(path.join(DATA_DIR, "nope.json"));
		assert.equal(state.status, "error");
		assert.ok(state.error);
	});

	it("signs an RS256 assertion for the calendar scope and exchanges it", async () => {
		const keyPath = await writeKeyFile();
		seedOwnerEmail();
		const state = await auth.connectServiceAccount(keyPath);
		assert.equal(state.status, "connected", state.error ?? undefined);
		assert.equal(stub.assertions.length, 1);
		const [header, payload] = stub.assertions[0]!.split(".");
		const claims = JSON.parse(Buffer.from(payload!, "base64url").toString("utf-8")) as Record<string, unknown>;
		const head = JSON.parse(Buffer.from(header!, "base64url").toString("utf-8")) as Record<string, unknown>;
		assert.equal(head.alg, "RS256");
		assert.equal(claims.iss, CLIENT_EMAIL);
		assert.equal(claims.aud, stub.tokenUrl);
		assert.equal(claims.scope, "https://www.googleapis.com/auth/calendar");
		assert.equal(typeof claims.exp, "number");
	});

	it("creates the Waffle calendar and shares it to the owner as owner", async () => {
		const keyPath = await writeKeyFile();
		seedOwnerEmail("owner@example.com");
		const state = await auth.connectServiceAccount(keyPath);
		assert.equal(state.status, "connected", state.error ?? undefined);
		const calendar = [...stub.calendars.values()][0];
		assert.ok(calendar);
		assert.equal(calendar.summary, "Waffle");
		assert.equal(state.calendarId, calendar.id);
		assert.equal(auth.readGcalStateRow().calendarId, calendar.id);
		assert.equal(stub.aclRules.length, 1);
		assert.equal(stub.aclRules[0]!.role, "owner");
		assert.deepEqual(stub.aclRules[0]!.scope, { type: "user", value: "owner@example.com" });
		// Design §7.5: the settings record mirrors the calendar id.
		assert.equal(resolveWaffle(readSettings()).calendarId, calendar.id);
		assert.ok(cachedAccessToken());
	});

	it("reconnecting reuses the same calendar instead of creating another", async () => {
		const keyPath = await writeKeyFile();
		seedOwnerEmail();
		const first = await auth.connectServiceAccount(keyPath);
		const second = await auth.connectServiceAccount(keyPath);
		assert.equal(first.status, "connected", first.error ?? undefined);
		assert.equal(second.status, "connected", second.error ?? undefined);
		assert.equal(first.calendarId, second.calendarId);
		assert.equal(stub.calendars.size, 1);
		const creates = stub.requests.filter((request) => request.method === "POST" && request.path.endsWith("/calendars"));
		assert.equal(creates.length, 1);
	});

	it("reuses a Waffle calendar that already exists in the calendar list", async () => {
		const keyPath = await writeKeyFile();
		seedOwnerEmail();
		stub.calendars.set("existing@group.calendar.google.com", {
			id: "existing@group.calendar.google.com",
			summary: "Waffle",
			timeZone: "Asia/Kuala_Lumpur",
		});
		const state = await auth.connectServiceAccount(keyPath);
		assert.equal(state.status, "connected", state.error ?? undefined);
		assert.equal(state.calendarId, "existing@group.calendar.google.com");
		assert.equal(stub.calendars.size, 1);
	});

	it("re-signs from the stored key path after the token cache is lost", async () => {
		const keyPath = await writeKeyFile();
		seedOwnerEmail();
		await auth.connectServiceAccount(keyPath);
		assert.equal(stub.assertions.length, 1);
		clearAccessToken();
		const token = await auth.ensureAccessToken();
		assert.equal(token, "stub-access-token");
		assert.equal(stub.assertions.length, 2, "a fresh assertion, no key re-entry");
	});

	it("connects when no owner email is stored, without inventing an ACL rule", async () => {
		const keyPath = await writeKeyFile();
		const state = await auth.connectServiceAccount(keyPath);
		assert.equal(state.status, "connected", state.error ?? undefined);
		assert.equal(stub.aclRules.length, 0);
		assert.equal(stub.calendars.size, 1);
	});
});

describe("gcalState / disconnectGcal", () => {
	it("starts disconnected with no calendar", () => {
		const state = auth.gcalState();
		assert.deepEqual(state, { status: "disconnected", calendarId: null, error: null });
	});

	it("disconnecting clears the token but keeps the calendar and mirrored events", async () => {
		const keyPath = await writeKeyFile();
		seedOwnerEmail();
		const connected = await auth.connectServiceAccount(keyPath);
		assert.ok(connected.calendarId);
		waffleDb()
			.prepare(
				"INSERT INTO gcal_events (event_id, calendar_id, task_id, etag, updated, status, summary, start_at, end_at, all_day, raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
			)
			.run("evt_keep", connected.calendarId, "task_keep", "\"e\"", "2026-11-01T00:00:00.000Z", "confirmed", "[Inbox] keep", "2026-11-02T09:00:00.000Z", null, 0, "{}");
		auth.disconnectGcal();
		assert.equal(auth.gcalState().status, "disconnected");
		assert.equal(auth.gcalState().calendarId, connected.calendarId);
		assert.equal(cachedAccessToken(), null);
		await assert.rejects(auth.ensureAccessToken(), (error: unknown) => error instanceof auth.GcalNotConnectedError);
		const rows = waffleDb().prepare("SELECT event_id FROM gcal_events").all() as { event_id: string }[];
		assert.deepEqual(rows.map((row) => row.event_id), ["evt_keep"]);
	});
});
