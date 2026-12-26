/**
 * The PUBLIC reverse-proxy mode (Tailscale Funnel / Cloudflare Tunnel):
 * a SECOND copy of the remote-access auth listener bound to 127.0.0.1
 * only, for a tunnel on the same machine to proxy into. Hermetic like
 * tests/remote-access-proxy.test.ts: a temp data dir before the first
 * server import, a stub upstream playing the local Next server, and a
 * real listener on an ephemeral loopback port.
 *
 * The public listener is the only place XFF and the forwarded origin are
 * trusted; the tailnet listener keeps the socket address as the client.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-remote-public-"));
process.env.LH_DATA_DIR = DATA_DIR;

const originalPort = process.env.PORT;
const originalPublicPort = process.env.LH_PUBLIC_PORT;
const originalPublicOrigin = process.env.LH_PUBLIC_ORIGIN;

let startPublicListener: typeof import("../src/server/remote-access.ts").startPublicListener;
let stopRemoteAccess: typeof import("../src/server/remote-access.ts").stopRemoteAccess;
let publicListenerState: typeof import("../src/server/remote-access.ts").publicListenerState;
let clientAddress: typeof import("../src/server/remote-access.ts").clientAddress;
let remoteAccessStatus: typeof import("../src/server/remote-access.ts").remoteAccessStatus;
let applyRemoteAccessFromSettings: typeof import("../src/server/remote-access.ts").applyRemoteAccessFromSettings;
let setRateLimiterForTest: typeof import("../src/server/remote-access.ts").setRateLimiterForTest;
let setPairRateLimiterForTest: typeof import("../src/server/remote-access.ts").setPairRateLimiterForTest;
let RateLimiter: typeof import("../src/server/remote-access.ts").RateLimiter;
let healthRoute: typeof import("../app/api/health/route.ts");
let pairRoute: typeof import("../app/api/pair/route.ts");

interface StubRequest {
	method: string;
	url: string | undefined;
	headers: http.IncomingHttpHeaders;
	body: string;
}

let lastSeen: StubRequest | null = null;
let upstream: http.Server;
let publicListener: { address: string; port: number } | null = null;

before(async () => {
	({
		startPublicListener,
		stopRemoteAccess,
		publicListenerState,
		clientAddress,
		remoteAccessStatus,
		applyRemoteAccessFromSettings,
		setRateLimiterForTest,
		setPairRateLimiterForTest,
		RateLimiter,
	} = await import("../src/server/remote-access.ts"));
	healthRoute = await import("../app/api/health/route.ts");
	pairRoute = await import("../app/api/pair/route.ts");

	// The stub "local Next": records every request and answers 200.
	upstream = http.createServer((req, res) => {
		let body = "";
		req.on("data", (chunk) => (body += chunk));
		req.on("end", () => {
			lastSeen = { method: req.method ?? "", url: req.url, headers: req.headers, body };
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ upstream: true }));
		});
	});
	await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
	process.env.PORT = String((upstream.address() as { port: number }).port);

	process.env.LH_PUBLIC_ORIGIN = "https://example.ts.net/";
	publicListener = await startPublicListener(0);
});

beforeEach(() => {
	// Generous per-IP bucket by default: individual tests lower it when
	// they are testing the limiter rather than the request path.
	setRateLimiterForTest(new RateLimiter(1000, 0));
	setPairRateLimiterForTest(new RateLimiter(1000, 0));
});

after(() => {
	if (originalPort === undefined) delete process.env.PORT;
	else process.env.PORT = originalPort;
	if (originalPublicPort === undefined) delete process.env.LH_PUBLIC_PORT;
	else process.env.LH_PUBLIC_PORT = originalPublicPort;
	if (originalPublicOrigin === undefined) delete process.env.LH_PUBLIC_ORIGIN;
	else process.env.LH_PUBLIC_ORIGIN = originalPublicOrigin;
	stopRemoteAccess();
	upstream?.close();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function request(
	pathname: string,
	opts: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				host: publicListener!.address,
				port: publicListener!.port,
				path: pathname,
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

describe("the public listener (loopback tunnel front)", () => {
	it("binds 127.0.0.1 only and proxies the health allowlist", async () => {
		assert.ok(publicListener, "the public listener started");
		assert.equal(publicListener!.address, "127.0.0.1");
		assert.ok(publicListener!.port > 0);
		assert.deepEqual(publicListenerState(), publicListener);

		const res = await request("/api/health", { headers: { "x-forwarded-for": "192.0.2.10" } });
		assert.equal(res.status, 200);
		assert.equal(lastSeen?.url, "/api/health", "health passes through unauthenticated");
	});

	it("GET /api/health advertises the public origin while the listener runs", async () => {
		const body = (await healthRoute.GET().json()) as { publicUrl: string | null };
		assert.equal(body.publicUrl, "https://example.ts.net", "trailing slashes stripped");
	});

	it("the pairing page uses the forwarded public origin", async () => {
		const res = await request("/", {
			headers: {
				accept: "text/html",
				"x-forwarded-proto": "https",
				host: "example.ts.net",
				"x-forwarded-for": "192.0.2.11",
			},
		});
		assert.equal(res.status, 200);
		assert.ok(res.body.includes("https://example.ts.net"), "the QR/pairing origin is the public one");
	});

	it("XFF is the rate-limit key on the public listener", async () => {
		setRateLimiterForTest(new RateLimiter(1, 0));
		const hit = (ip: string) => request("/api/graph", { headers: { "x-forwarded-for": ip } });
		assert.equal((await hit("203.0.113.1")).status, 401, "first request from client A");
		assert.equal((await hit("203.0.113.1")).status, 429, "client A's bucket is empty");
		assert.equal((await hit("203.0.113.2")).status, 401, "client B has its own bucket");
	});

	it("clientAddress trusts XFF only in public mode", () => {
		assert.equal(clientAddress(true, { "x-forwarded-for": "1.1.1.1, 10.0.0.1" }, "127.0.0.1"), "1.1.1.1");
		assert.equal(clientAddress(true, {}, "127.0.0.1"), "127.0.0.1", "no XFF → socket");
		assert.equal(clientAddress(false, { "x-forwarded-for": "1.1.1.1" }, "100.64.0.5"), "100.64.0.5");
	});

	it("adds HSTS on an HTTPS-terminated proxied response, and not otherwise", async () => {
		const httpsRes = await request("/api/pair", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-forwarded-proto": "https",
				"x-forwarded-for": "192.0.2.20",
				host: "example.ts.net",
			},
			body: "{}",
		});
		assert.equal(httpsRes.status, 200);
		assert.equal(httpsRes.headers["strict-transport-security"], "max-age=31536000");
		assert.equal(lastSeen?.headers["x-lh-https"], "1", "the upstream learns the request is HTTPS");

		const plainRes = await request("/api/pair", {
			method: "POST",
			headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.21" },
			body: "{}",
		});
		assert.equal(plainRes.status, 200);
		assert.equal(plainRes.headers["strict-transport-security"], undefined);
		assert.equal(lastSeen?.headers["x-lh-https"], undefined);
	});

	it("POST /api/pair sets a Secure cookie only when x-lh-https is present", async () => {
		const pairingToken = remoteAccessStatus().pairingToken;
		const post = (headers: Record<string, string>) =>
			pairRoute.POST(
				new Request("http://localhost/api/pair", {
					method: "POST",
					headers: { "content-type": "application/json", ...headers },
					body: JSON.stringify({ pairingToken, name: "Secure Checker" }),
				}),
			);

		const secure = await post({ "x-lh-https": "1" });
		assert.equal(secure.status, 200);
		const secureCookie = secure.headers.get("set-cookie") ?? "";
		assert.ok(secureCookie.includes("; Secure"), "Secure over an HTTPS front");
		assert.ok(secureCookie.includes("HttpOnly"));
		assert.ok(secureCookie.includes("SameSite=Lax"));
		assert.ok(secureCookie.includes("Max-Age=31536000"));

		const plain = await post({});
		assert.equal(plain.status, 200);
		assert.ok(!(plain.headers.get("set-cookie") ?? "").includes("Secure"), "no Secure over plain HTTP");
	});

	it("the GLOBAL pair bucket 429s new client IPs after its burst", async () => {
		setPairRateLimiterForTest(new RateLimiter(2, 0));
		const pair = (ip: string) =>
			request("/api/pair", {
				method: "POST",
				headers: { "content-type": "application/json", "x-forwarded-for": ip },
				body: "{}",
			});
		assert.equal((await pair("198.51.100.1")).status, 200);
		assert.equal((await pair("198.51.100.2")).status, 200);
		assert.equal((await pair("198.51.100.3")).status, 429, "a fresh IP cannot extend the burst");
	});
});

describe("applyRemoteAccessFromSettings follows LH_PUBLIC_PORT", () => {
	/** A currently free loopback port (bound then released). */
	const freePort = async (): Promise<number> => {
		const probe = http.createServer();
		await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
		const port = (probe.address() as { port: number }).port;
		await new Promise<void>((resolve) => probe.close(() => resolve()));
		return port;
	};

	it("starts with the env set and stops when it is removed or disabled", async () => {
		const settingsPath = path.join(DATA_DIR, "settings.json");
		const listenerPort = await freePort();
		const publicPort = await freePort();
		fs.writeFileSync(
			settingsPath,
			JSON.stringify({ remoteAccess: { enabled: true, port: listenerPort } }),
			"utf-8",
		);
		try {
			process.env.LH_PUBLIC_PORT = String(publicPort);
			await applyRemoteAccessFromSettings();
			assert.deepEqual(publicListenerState(), { address: "127.0.0.1", port: publicPort });

			delete process.env.LH_PUBLIC_PORT;
			await applyRemoteAccessFromSettings();
			assert.equal(publicListenerState(), null, "removing the env tears the public listener down");
		} finally {
			if (originalPublicPort === undefined) delete process.env.LH_PUBLIC_PORT;
			else process.env.LH_PUBLIC_PORT = originalPublicPort;

			fs.writeFileSync(
				settingsPath,
				JSON.stringify({ remoteAccess: { enabled: false, port: listenerPort } }),
				"utf-8",
			);
			try {
				process.env.LH_PUBLIC_PORT = String(publicPort);
				await applyRemoteAccessFromSettings();
				assert.equal(publicListenerState(), null, "disabled stops the public listener too");
			} finally {
				fs.rmSync(settingsPath, { force: true });
				stopRemoteAccess();
			}
		}
	});
});
