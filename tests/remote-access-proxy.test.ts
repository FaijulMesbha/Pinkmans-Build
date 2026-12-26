/**
 * The remote-access listener, end-to-end on loopback (WAFFLE M3,
 * docs/waffle.md #13): a stub upstream plays the local Next server; the
 * real listener (real pairing registry, real auth door) binds an
 * ephemeral port on a private interface and must:
 *
 *   401 unauthenticated API traffic, serve the pairing page for browser
 *   navigations, let ONLY POST /api/pair through unauthenticated, forward
 *   authenticated traffic byte-for-byte (cookies, bearer, and the
 *   EventSource ?access_token= seam), stream SSE, 429 over the rate
 *   limit, stamp x-forwarded-for, and inject the host's desktop
 *   capability secret after authentication (inbound values are always
 *   stripped first — a remote client can never forge it).
 *
 * Loopback servers in tests are house convention
 * (tests/browser-service-readiness.test.ts). Skipped honestly on a host
 * with no private IPv4 interface to bind.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-remote-proxy-"));

/** The host's desktop capability secret, set for this file only. */
const TEST_DESKTOP_SECRET = "s".repeat(64);
const originalDesktopSecret = process.env.LH_DESKTOP_API_SECRET;

let startRemoteAccess: typeof import("../src/server/remote-access.ts").startRemoteAccess;
let stopRemoteAccess: typeof import("../src/server/remote-access.ts").stopRemoteAccess;
let pairDevice: typeof import("../src/server/remote-access.ts").pairDevice;
let setRateLimiterForTest: typeof import("../src/server/remote-access.ts").setRateLimiterForTest;
let RateLimiter: typeof import("../src/server/remote-access.ts").RateLimiter;

/** What the stub upstream saw, last request. */
let lastSeen: { method: string; url: string | undefined; headers: http.IncomingHttpHeaders; body: string } | null = null;

const seenRequests: string[] = [];

let upstream: http.Server;
let upstreamPort = 0;
let listener: { address: string; port: number } | null = null;

before(async () => {
	process.env.LH_DESKTOP_API_SECRET = TEST_DESKTOP_SECRET;
	({
		startRemoteAccess,
		stopRemoteAccess,
		pairDevice,
		setRateLimiterForTest,
		RateLimiter,
	} = await import("../src/server/remote-access.ts"));

	// The stub "local Next": records and replies. /sse streams three
	// events with real gaps (the passthrough must not buffer).
	upstream = http.createServer((req, res) => {
		let body = "";
		req.on("data", (chunk) => (body += chunk));
		req.on("end", () => {
			lastSeen = { method: req.method ?? "", url: req.url, headers: req.headers, body };
			seenRequests.push(`${req.method} ${req.url}`);
			if (req.url === "/api/events") {
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.flushHeaders();
				// One instant frame, then a 300 ms silence: the client must
				// SEE the headers + first frame well before the response ends.
				res.write("event: tick\ndata: first\n\n");
				let i = 1;
				const timer = setInterval(() => {
					res.write(`event: tick\ndata: ${i}\n\n`);
					if (++i >= 3) {
						clearInterval(timer);
						res.end();
					}
				}, 300);
				res.on("close", () => clearInterval(timer));
				return;
			}
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ upstream: true, sawBody: body }));
		});
	});
	await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
	upstreamPort = (upstream.address() as { port: number }).port;
	process.env.PORT = String(upstreamPort);

	// Bind the real listener on a REAL private interface of this machine
	// (the module's own candidate classification — loopback is refused by
	// design, so the test binds whatever LAN/Tailscale address exists).
	const candidates = (await import("../src/server/remote-access.ts")).interfaceCandidates();
	const candidate = candidates[0];
	if (!candidate) {
		console.warn("no private IPv4 interface — proxy tests skipped");
		return;
	}
	listener = (await startRemoteAccess({ enabled: true, port: 0, interfaceAddress: candidate.address })).find(
		(bound) => bound.address === candidate.address,
	) ?? null;
});

beforeEach(() => {
	// A fresh tiny bucket per test: the 429 path is reachable in a handful
	// of requests, and tests don't starve each other.
	setRateLimiterForTest(new RateLimiter(6, 0.001));
});

after(() => {
	if (originalDesktopSecret === undefined) delete process.env.LH_DESKTOP_API_SECRET;
	else process.env.LH_DESKTOP_API_SECRET = originalDesktopSecret;
	stopRemoteAccess();
	upstream.close();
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

describe("the remote listener (loopback end-to-end)", () => {
	it("binds for real", () => {
		assert.ok(listener, "a private interface existed to bind");
		assert.ok(listener!.port > 0);
	});

	it("serves the pairing page for unauthenticated browser navigations", async () => {
		const res = await request("/", { headers: { accept: "text/html" } });
		assert.equal(res.status, 200);
		assert.ok(res.body.includes("Pair with LearnHarness Waffle"));
	});

	it("401s unauthenticated API traffic with JSON, never the app", async () => {
		const res = await request("/api/graph");
		assert.equal(res.status, 401);
		assert.deepEqual(JSON.parse(res.body), { error: "device not paired" });
		assert.equal(lastSeen, null, "nothing reached the upstream");
	});

	it("lets ONLY POST /api/pair through unauthenticated (the pairing door)", async () => {
		const res = await request("/api/pair", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ pairingToken: "whatever", name: "X" }),
		});
		assert.equal(res.status, 200);
		assert.ok(lastSeen?.url?.startsWith("/api/pair"));
	});

	it("serves the PWA's static assets (manifest, icons, favicon) without a device token", async () => {
		for (const asset of ["/manifest.webmanifest", "/favicon.ico", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon-maskable-512.png"]) {
			const res = await request(asset);
			assert.equal(res.status, 200, asset);
			assert.equal(lastSeen?.url, asset, asset);
			// The capability secret never rides the credential-free path.
			assert.equal(lastSeen!.headers["x-learnharness-desktop"], undefined, asset);
		}
	});

	it("keeps unpaired /api/* 401 — the static window opens nothing else", async () => {
		for (const path of ["/api/graph", "/api/subscriptions", "/api/stt/token", "/icons/extra.png"]) {
			assert.equal((await request(path)).status, 401, path);
		}
	});

	it("a GET to the pairing path is NOT the door (401)", async () => {
		const res = await request("/api/pair");
		assert.equal(res.status, 401);
	});

	it("forwards authenticated traffic — cookie, bearer, and query credentials", async () => {
		const { pairingToken } = (await import("../src/server/remote-access.ts")).remoteAccessStatus();
		const { token } = pairDevice(pairingToken, "Test Tablet")!;
		const credentialHeaders: Record<string, string>[] = [
			{ cookie: `lh_device=${token}` },
			{ authorization: `Bearer ${token}` },
		];
		for (const headers of credentialHeaders) {
			const res = await request("/api/graph", { headers });
			assert.equal(res.status, 200);
			assert.deepEqual(JSON.parse(res.body), { upstream: true, sawBody: "" });
		}
		// EventSource's seam: the token rides the query string.
		const res = await request(`/api/graph?access_token=${token}`);
		assert.equal(res.status, 200);
		assert.ok(seenRequests.includes("GET /api/graph"));
	});

	it("a device revoked through the app's route 401s on the next request, no restart", async () => {
		const remote = await import("../src/server/remote-access.ts");
		const { PUT } = await import("../app/api/remote-access/route.ts");
		const { device, token } = remote.pairDevice(remote.remoteAccessStatus().pairingToken, "Doomed")!;
		assert.equal((await request("/api/graph", { headers: { cookie: `lh_device=${token}` } })).status, 200);

		const revoked = await PUT(
			new Request("http://localhost/api/remote-access", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ action: "revoke", deviceId: device.id }),
			}),
		);
		assert.equal(revoked.status, 200);
		assert.equal(((await revoked.json()) as { ok: boolean }).ok, true);

		assert.equal((await request("/api/graph", { headers: { cookie: `lh_device=${token}` } })).status, 401);
		assert.equal((await request("/api/graph", { headers: { authorization: `Bearer ${token}` } })).status, 401);
	});

	it("forwards the host's desktop secret on authenticated traffic", async () => {
		const { pairingToken } = (await import("../src/server/remote-access.ts")).remoteAccessStatus();
		const { token } = pairDevice(pairingToken, "Secret Checker")!;
		const res = await request("/api/graph", { headers: { cookie: `lh_device=${token}` } });
		assert.equal(res.status, 200);
		assert.ok(lastSeen);
		assert.equal(lastSeen!.headers["x-learnharness-desktop"], TEST_DESKTOP_SECRET);
	});

	it("forwards the host's desktop secret through the pairing door", async () => {
		const { pairingToken } = (await import("../src/server/remote-access.ts")).remoteAccessStatus();
		const res = await request("/api/pair", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ pairingToken, name: "New Phone" }),
		});
		assert.equal(res.status, 200);
		assert.ok(lastSeen?.url?.startsWith("/api/pair"));
		assert.equal(lastSeen!.headers["x-learnharness-desktop"], TEST_DESKTOP_SECRET);
	});

	it("replaces an inbound desktop secret — a remote client can never forge it", async () => {
		const { pairingToken } = (await import("../src/server/remote-access.ts")).remoteAccessStatus();
		const { token } = pairDevice(pairingToken, "Forger")!;
		const res = await request("/api/graph", {
			headers: { cookie: `lh_device=${token}`, "x-learnharness-desktop": "forged" },
		});
		assert.equal(res.status, 200);
		assert.ok(lastSeen);
		assert.equal(lastSeen!.headers["x-learnharness-desktop"], TEST_DESKTOP_SECRET);
		assert.notEqual(lastSeen!.headers["x-learnharness-desktop"], "forged");
	});

	it("keeps working when the host secret is absent (dev/headless)", async () => {
		const { pairingToken } = (await import("../src/server/remote-access.ts")).remoteAccessStatus();
		const { token } = pairDevice(pairingToken, "Headless Checker")!;
		delete process.env.LH_DESKTOP_API_SECRET;
		try {
			const res = await request("/api/graph", { headers: { cookie: `lh_device=${token}` } });
			assert.equal(res.status, 200);
			assert.ok(lastSeen);
			assert.equal(lastSeen!.headers["x-learnharness-desktop"], undefined, "no secret, no header, no throw");
		} finally {
			process.env.LH_DESKTOP_API_SECRET = TEST_DESKTOP_SECRET;
		}
	});

	it("streams SSE through unbuffered (all three events, in order)", async () => {
		const { pairingToken } = (await import("../src/server/remote-access.ts")).remoteAccessStatus();
		const { token } = pairDevice(pairingToken, "SSE Watcher")!;
		const events: string[] = await new Promise((resolve, reject) => {
			const req = http.request(
				{ host: listener!.address, port: listener!.port, path: "/api/events", headers: { cookie: `lh_device=${token}` } },
				(res) => {
					let buffer = "";
					const got: string[] = [];
					if (res.statusCode !== 200) {
						reject(new Error(`SSE test got status ${res.statusCode}`));
						req.destroy();
						return;
					}
					res.on("data", (chunk) => {
						buffer += chunk;
						let idx;
						while ((idx = buffer.indexOf("\n\n")) >= 0) {
							got.push(buffer.slice(0, idx));
							buffer = buffer.slice(idx + 2);
						}
						if (got.length >= 3) {
							res.destroy();
							resolve(got);
						}
					});
					res.on("error", reject);
				},
			);
			req.on("error", reject);
			req.end();
		});
		assert.equal(events.length, 3);
		assert.ok(events[0]!.includes("event: tick"), "first event first");
		assert.ok(events[0]!.includes("data:") && events[2]!.includes("data: 2"));
	});

	it("delivers the first SSE frame before the upstream finishes (no buffering)", async () => {
		const { pairingToken } = (await import("../src/server/remote-access.ts")).remoteAccessStatus();
		const { token } = pairDevice(pairingToken, "Early Frame")!;
		const started = Date.now();
		const { elapsed, headers, first } = await new Promise<{ elapsed: number; headers: http.IncomingHttpHeaders; first: string }>((resolve, reject) => {
			const req = http.request(
				{ host: listener!.address, port: listener!.port, path: "/api/events", headers: { cookie: `lh_device=${token}` } },
				(res) => {
					res.once("data", (chunk) => {
						resolve({ elapsed: Date.now() - started, headers: res.headers, first: String(chunk) });
						res.destroy();
						req.destroy();
					});
					res.on("error", () => {});
				},
			);
			req.on("error", () => {});
			req.end();
		});
		assert.ok(first.includes("data: first"), `first chunk was ${JSON.stringify(first)}`);
		assert.ok(elapsed < 250, `first frame arrived after ${elapsed} ms (buffered)`);
		assert.match(String(headers["content-type"]), /text\/event-stream/);
		assert.match(String(headers["cache-control"]), /no-transform/);
		assert.equal(headers["x-accel-buffering"], "no");
	});

	it("stamps x-forwarded-for and replaces a forged desktop secret with the host's", async () => {
		const { pairingToken } = (await import("../src/server/remote-access.ts")).remoteAccessStatus();
		const { token } = pairDevice(pairingToken, "Header Checker")!;
		await request("/api/anything", {
			method: "POST",
			headers: { cookie: `lh_device=${token}`, "content-type": "text/plain", "x-learnharness-desktop": "forged" },
			body: "payload",
		});
		assert.ok(lastSeen);
		assert.ok(lastSeen!.headers["x-forwarded-for"], "the proxy marks forwarded traffic");
		assert.equal(lastSeen!.headers["x-learnharness-desktop"], TEST_DESKTOP_SECRET, "the host's secret replaces the forged one");
		assert.equal(lastSeen!.body, "payload", "bodies pass through");
	});

	it("429s past the bucket (and says retry-after)", async () => {
		const statuses: number[] = [];
		for (let i = 0; i < 10; i++) {
			statuses.push((await request("/api/graph")).status);
		}
		assert.ok(statuses.includes(429), `expected a 429 among ${statuses.join(",")}`);
		const limited = statuses.indexOf(429);
		assert.ok(statuses.slice(limited).every((s) => s === 429), "once out, stays out (refill ~0)");
	});
});
