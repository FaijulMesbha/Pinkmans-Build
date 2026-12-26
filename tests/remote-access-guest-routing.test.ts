/**
 * The remote listener's GUEST ROUTING (guest-session wave, 2026-11-03),
 * end-to-end on loopback: a pair of stub upstreams plays the owner's Next
 * server (PORT) and the guest app (LH_GUEST_PORT); the real listener binds
 * an ephemeral port on a private interface and must route by the device's
 * PAIRED ROLE — owner devices land on the owner's app, guest devices on
 * 127.0.0.1:LH_GUEST_PORT — while a host without LH_GUEST_PORT 503s guest
 * traffic with a clear error (never a leak onto the owner's app). The auth
 * door is unchanged: roles change nothing about 401 or the pairing door.
 *
 * Harness mirrors tests/remote-access-proxy.test.ts exactly (tmp data dir
 * before import, real listener, per-test rate-limit bucket). Skipped
 * honestly on a host with no private IPv4 interface to bind.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-remote-guest-"));
const TEST_DATA_DIR = process.env.LH_DATA_DIR;

/** The host's desktop capability secret, set for this file only. */
const TEST_DESKTOP_SECRET = "g".repeat(64);
const originalDesktopSecret = process.env.LH_DESKTOP_API_SECRET;
const originalPort = process.env.PORT;
const originalGuestPort = process.env.LH_GUEST_PORT;

let startRemoteAccess: typeof import("../src/server/remote-access.ts").startRemoteAccess;
let stopRemoteAccess: typeof import("../src/server/remote-access.ts").stopRemoteAccess;
let pairDevice: typeof import("../src/server/remote-access.ts").pairDevice;
let createGuestInvite: typeof import("../src/server/remote-access.ts").createGuestInvite;
let remoteAccessStatus: typeof import("../src/server/remote-access.ts").remoteAccessStatus;
let setRateLimiterForTest: typeof import("../src/server/remote-access.ts").setRateLimiterForTest;
let RateLimiter: typeof import("../src/server/remote-access.ts").RateLimiter;

interface StubRequest {
	method: string;
	url: string | undefined;
	headers: http.IncomingHttpHeaders;
	body: string;
}

/** A stub upstream that records EVERY request and answers with its label. */
function makeStub(label: string): { requests: StubRequest[]; server: http.Server } {
	const requests: StubRequest[] = [];
	const server = http.createServer((req, res) => {
		let body = "";
		req.on("data", (chunk) => (body += chunk));
		req.on("end", () => {
			requests.push({ method: req.method ?? "", url: req.url, headers: req.headers, body });
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ upstream: label, sawBody: body }));
		});
	});
	return { requests, server };
}

let mainStub: ReturnType<typeof makeStub>;
let guestStub: ReturnType<typeof makeStub>;
let listener: { address: string; port: number } | null = null;
let guestPort = 0;
let ownerToken = "";
let guestToken = "";

before(async () => {
	process.env.LH_DESKTOP_API_SECRET = TEST_DESKTOP_SECRET;
	({
		startRemoteAccess,
		stopRemoteAccess,
		pairDevice,
		createGuestInvite,
		remoteAccessStatus,
		setRateLimiterForTest,
		RateLimiter,
	} = await import("../src/server/remote-access.ts"));

	mainStub = makeStub("main");
	guestStub = makeStub("guest");
	await new Promise<void>((resolve) => mainStub.server.listen(0, "127.0.0.1", resolve));
	await new Promise<void>((resolve) => guestStub.server.listen(0, "127.0.0.1", resolve));
	const mainPort = (mainStub.server.address() as { port: number }).port;
	guestPort = (guestStub.server.address() as { port: number }).port;
	process.env.PORT = String(mainPort);
	process.env.LH_GUEST_PORT = String(guestPort);

	// Bind the real listener on a REAL private interface of this machine
	// (loopback is refused by design — same harness as the proxy tests).
	const candidates = (await import("../src/server/remote-access.ts")).interfaceCandidates();
	const candidate = candidates[0];
	if (!candidate) {
		console.warn("no private IPv4 interface — guest-routing tests skipped");
		return;
	}
	listener = (await startRemoteAccess({ enabled: true, port: 0, interfaceAddress: candidate.address })).find(
		(bound) => bound.address === candidate.address,
	) ?? null;

	// Pair BOTH roles up front; tests match devices by the returned token
	// (the registry is a module singleton for the whole file run).
	let seq = 0;
	const uniqueName = (base: string): string => `${base} ${++seq}-${Date.now()}`;
	ownerToken = pairDevice(remoteAccessStatus().pairingToken, uniqueName("Guest Route Owner"))!.token;
	guestToken = pairDevice(createGuestInvite(), uniqueName("Guest Route Guest"))!.token;
});

beforeEach(() => {
	// A fresh tiny bucket per test: the 429 path stays reachable and tests
	// don't starve each other (the original's pattern).
	setRateLimiterForTest(new RateLimiter(6, 0.001));
});

after(() => {
	if (originalDesktopSecret === undefined) delete process.env.LH_DESKTOP_API_SECRET;
	else process.env.LH_DESKTOP_API_SECRET = originalDesktopSecret;
	if (originalPort === undefined) delete process.env.PORT;
	else process.env.PORT = originalPort;
	if (originalGuestPort === undefined) delete process.env.LH_GUEST_PORT;
	else process.env.LH_GUEST_PORT = originalGuestPort;
	stopRemoteAccess();
	mainStub?.server.close();
	guestStub?.server.close();
	fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
});

function request(
	path: string,
	opts: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				host: listener!.address,
				port: listener!.port,
				path,
				method: opts.method ?? "GET",
				headers: opts.headers,
			},
			(res) => {
				let body = "";
				res.on("data", (c) => (body += c));
				res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
			},
		);
		req.on("error", reject);
		if (opts.body) req.write(opts.body);
		req.end();
	});
}

describe("the remote listener routes by paired role (guest-session wave)", () => {
	it("binds for real", () => {
		assert.ok(listener, "a private interface existed to bind");
		assert.ok(listener!.port > 0);
	});

	it("an OWNER-paired device lands on the MAIN stub, never the guest app", async () => {
		const beforeMain = mainStub.requests.length;
		const beforeGuest = guestStub.requests.length;
		const res = await request("/api/graph", { headers: { cookie: `lh_device=${ownerToken}` } });
		assert.equal(res.status, 200);
		assert.deepEqual(JSON.parse(res.body), { upstream: "main", sawBody: "" }, "the owner's app answered");
		assert.equal(mainStub.requests.length, beforeMain + 1);
		assert.equal(guestStub.requests.length, beforeGuest, "the guest app saw nothing");
	});

	it("a GUEST-invite device lands on the GUEST stub with the loopback host header", async () => {
		const beforeMain = mainStub.requests.length;
		const beforeGuest = guestStub.requests.length;
		const res = await request("/api/graph", { headers: { cookie: `lh_device=${guestToken}` } });
		assert.equal(res.status, 200);
		assert.deepEqual(JSON.parse(res.body), { upstream: "guest", sawBody: "" }, "the guest app answered");
		assert.equal(guestStub.requests.length, beforeGuest + 1);
		assert.equal(mainStub.requests.length, beforeMain, "the owner's app saw nothing");
		const seen = guestStub.requests.at(-1)!;
		assert.equal(seen.headers.host, `127.0.0.1:${guestPort}`, "host header names the guest upstream");
	});

	it("no LH_GUEST_PORT → the guest device 503s with a clear error and NEITHER stub is touched", async () => {
		const hadGuestPort = process.env.LH_GUEST_PORT;
		delete process.env.LH_GUEST_PORT;
		try {
			const beforeMain = mainStub.requests.length;
			const beforeGuest = guestStub.requests.length;
			const res = await request("/api/graph", { headers: { cookie: `lh_device=${guestToken}` } });
			assert.equal(res.status, 503);
			assert.deepEqual(JSON.parse(res.body), { error: "guest access is not enabled on this host" });
			assert.equal(mainStub.requests.length, beforeMain, "no leak onto the owner's app");
			assert.equal(guestStub.requests.length, beforeGuest);
		} finally {
			if (hadGuestPort === undefined) delete process.env.LH_GUEST_PORT;
			else process.env.LH_GUEST_PORT = hadGuestPort;
		}
	});

	it("an UNAUTHENTICATED request still 401s — roles change nothing about the auth door", async () => {
		const beforeMain = mainStub.requests.length;
		const beforeGuest = guestStub.requests.length;
		const res = await request("/api/graph");
		assert.equal(res.status, 401);
		assert.deepEqual(JSON.parse(res.body), { error: "device not paired" });
		assert.equal(mainStub.requests.length, beforeMain, "nothing reached the main upstream");
		assert.equal(guestStub.requests.length, beforeGuest, "nothing reached the guest upstream");
	});

	it("the pairing door still proxies to the MAIN stub regardless of roles", async () => {
		const beforeMain = mainStub.requests.length;
		const beforeGuest = guestStub.requests.length;
		const pairingToken = remoteAccessStatus().pairingToken;
		const res = await request("/api/pair", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ pairingToken, name: "Door Paired" }),
		});
		assert.equal(res.status, 200);
		assert.deepEqual(JSON.parse(res.body), { upstream: "main", sawBody: JSON.stringify({ pairingToken, name: "Door Paired" }) });
		const seen = mainStub.requests.at(-1)!;
		assert.ok(seen.url?.startsWith("/api/pair"));
		assert.ok(seen.body.includes(pairingToken), "the pairing secret rode through to the main app");
		assert.equal(mainStub.requests.length, beforeMain + 1);
		assert.equal(guestStub.requests.length, beforeGuest, "the guest app never sees pairing");
	});
});
