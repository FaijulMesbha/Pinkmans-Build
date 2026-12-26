/**
 * Remote device access — the core pieces (WAFFLE M3, docs/waffle.md #13):
 * interface candidate classification, the rate limiter, the pairing
 * token/device registry, and the presented-credential parse. The proxy's
 * loopback behavior is pinned separately (tests/remote-access-proxy.test.ts).
 *
 * Hermetic: LH_DATA_DIR → a temp dir, set BEFORE the first server import
 * (the env-at-module-load seam, same harness as tests/commit-positions.test.ts).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { before, describe, it } from "node:test";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-remote-core-"));

let interfaceCandidates: typeof import("../src/server/remote-access.ts").interfaceCandidates;
let RateLimiter: typeof import("../src/server/remote-access.ts").RateLimiter;
let pairDevice: typeof import("../src/server/remote-access.ts").pairDevice;
let revokeDevice: typeof import("../src/server/remote-access.ts").revokeDevice;
let regeneratePairingToken: typeof import("../src/server/remote-access.ts").regeneratePairingToken;
let remoteAccessStatus: typeof import("../src/server/remote-access.ts").remoteAccessStatus;
let isDeviceTokenPresented: typeof import("../src/server/remote-access.ts").isDeviceTokenPresented;
let presentedCredential: typeof import("../src/server/remote-access.ts").presentedCredential;
let pairingPageHtml: typeof import("../src/server/remote-access.ts").pairingPageHtml;
let bindPlan: typeof import("../src/server/remote-access.ts").bindPlan;
let startRemoteAccess: typeof import("../src/server/remote-access.ts").startRemoteAccess;
let stopRemoteAccess: typeof import("../src/server/remote-access.ts").stopRemoteAccess;
let remoteListenerState: typeof import("../src/server/remote-access.ts").remoteListenerState;
let convergeListenerSet: typeof import("../src/server/remote-access.ts").convergeListenerSet;
let applyRemoteAccessFromSettings: typeof import("../src/server/remote-access.ts").applyRemoteAccessFromSettings;

before(async () => {
	({
		interfaceCandidates,
		RateLimiter,
		pairDevice,
		revokeDevice,
		regeneratePairingToken,
		remoteAccessStatus,
		isDeviceTokenPresented,
		presentedCredential,
		pairingPageHtml,
		bindPlan,
		startRemoteAccess,
		stopRemoteAccess,
		remoteListenerState,
		convergeListenerSet,
		applyRemoteAccessFromSettings,
	} = await import("../src/server/remote-access.ts"));
});

const ifaces = (entries: Record<string, Array<Partial<os.NetworkInterfaceInfo>>>): Record<string, os.NetworkInterfaceInfo[]> =>
	Object.fromEntries(
		Object.entries(entries).map(([name, list]) => [
			name,
			list.map((i) => ({ address: "", family: "IPv4", internal: false, ...i }) as os.NetworkInterfaceInfo),
		]),
	);

describe("interfaceCandidates (private-only, Tailscale first)", () => {
	const mixed = () =>
		ifaces({
			tailscale0: [{ address: "100.101.42.7" }],
			wlan0: [{ address: "192.168.1.20" }],
			eth0: [{ address: "10.0.0.5" }],
			docker0: [{ address: "172.17.0.1" }],
		});

	it("LAN candidates need allowLan (the caller passes the setting); tailscale is always offered", () => {
		assert.deepEqual(interfaceCandidates(mixed(), false), [
			{ address: "100.101.42.7", name: "tailscale0", kind: "tailscale" },
		]);
		assert.deepEqual(interfaceCandidates(mixed(), true), [
			{ address: "100.101.42.7", name: "tailscale0", kind: "tailscale" },
			{ address: "172.17.0.1", name: "docker0", kind: "lan" },
			{ address: "10.0.0.5", name: "eth0", kind: "lan" },
			{ address: "192.168.1.20", name: "wlan0", kind: "lan" },
		]);
	});

	it("without an explicit allowLan, only LH_REMOTE_ALLOW_LAN=1 opts LAN in", () => {
		const original = process.env.LH_REMOTE_ALLOW_LAN;
		try {
			delete process.env.LH_REMOTE_ALLOW_LAN;
			assert.equal(interfaceCandidates(mixed()).length, 1);
			process.env.LH_REMOTE_ALLOW_LAN = "1";
			assert.equal(interfaceCandidates(mixed()).length, 4);
		} finally {
			if (original === undefined) delete process.env.LH_REMOTE_ALLOW_LAN;
			else process.env.LH_REMOTE_ALLOW_LAN = original;
		}
	});

	it("an unnamed tailscale NIC is still tailscale via the CGNAT range", () => {
		const out = interfaceCandidates(ifaces({ wg0: [{ address: "100.64.0.12" }] }), true);
		assert.deepEqual(out, [{ address: "100.64.0.12", name: "wg0", kind: "tailscale" }]);
		// The CGNAT span ends at 100.127.255.255 — 100.128+ is NOT tailscale.
		const beyond = interfaceCandidates(ifaces({ wg1: [{ address: "100.128.0.1" }] }), true);
		assert.deepEqual(beyond, []);
	});

	it("loopback, public WAN, and IPv6 link-local are never offered", () => {
		const out = interfaceCandidates(
			ifaces({
				lo: [{ address: "127.0.0.1", internal: true }],
				eth1: [{ address: "203.0.113.9" }],
				eth2: [{ address: "fe80::1%eth2", family: "IPv6" as const }],
			}),
			true,
		);
		assert.deepEqual(out, []);
	});
});

describe("bindPlan (the bind set rule)", () => {
	const candidates = [
		{ address: "100.64.0.1", name: "tailscale0", kind: "tailscale" as const },
		{ address: "100.86.144.22", name: "tailscale1", kind: "tailscale" as const },
		{ address: "192.168.100.17", name: "wlan1", kind: "lan" as const },
	];
	const loopback = { address: "127.0.0.1", name: "loopback", kind: "loopback" as const };

	it("loopback first, then every tailscale, then every LAN when allowed", () => {
		assert.deepEqual(bindPlan({}, candidates, true), [loopback, ...candidates]);
		assert.deepEqual(bindPlan({ allowLan: true }, candidates, false), [loopback, candidates[0], candidates[1]]);
	});

	it("an explicit private override binds exactly that plus loopback", () => {
		assert.deepEqual(bindPlan({ interfaceAddress: "192.168.100.17" }, candidates, true), [loopback, candidates[2]]);
	});

	it("a vanished override binds loopback alone; a public address or garbage falls back to auto", () => {
		// A vanished private pick still binds loopback alone (an explicit
		// override is honored literally); public/garbage is not an override.
		assert.deepEqual(bindPlan({ interfaceAddress: "10.9.9.9" }, candidates, true), [loopback]);
		for (const interfaceAddress of ["203.0.113.9", "0.0.0.0", "nonsense"]) {
			assert.deepEqual(bindPlan({ interfaceAddress }, candidates, true), [loopback, ...candidates], interfaceAddress);
		}
	});

	it("nothing bindable still yields loopback (never an empty plan)", () => {
		assert.deepEqual(bindPlan({}, [], true), [loopback]);
	});

	it("duplicates are dropped", () => {
		const dup = [candidates[0]!, { ...candidates[0]!, name: "tailscale9" }];
		assert.deepEqual(bindPlan({}, dup, true), [loopback, candidates[0]]);
	});
});

describe("listener lifecycle (boot never hangs)", () => {
	const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
		new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
			promise.then(
				(value) => {
					clearTimeout(timer);
					resolve(value);
				},
				(err) => {
					clearTimeout(timer);
					reject(err);
				},
			);
		});
	const at = (address: string) => ({ address, name: "lo", kind: "loopback" as const });

	it("an EADDRINUSE bind resolves empty instead of hanging boot", async () => {
		const blocker = http.createServer();
		await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
		const bound = (blocker.address() as { port: number }).port;
		try {
			const result = await withTimeout(
				startRemoteAccess({ enabled: true, interfaceAddress: "127.0.0.1", port: bound }, [at("127.0.0.1")]),
				2000,
			);
			assert.deepEqual(result, []);
			assert.deepEqual(remoteListenerState(), [], "a failed bind leaves no active listener");
		} finally {
			stopRemoteAccess();
			await new Promise<void>((resolve) => blocker.close(() => resolve()));
		}
	});

	it("boot survives ONE failing address: the other listeners in the plan stay up", async () => {
		// 203.0.113.9 is TEST-NET-3: not assigned to any local interface, so
		// its bind fails at the kernel (EADDRNOTAVAIL) — the loopback entry
		// in the SAME plan must still come up, and the call must resolve.
		const set = await withTimeout(convergeListenerSet([at("127.0.0.1"), at("203.0.113.9")], 0), 2000);
		try {
			assert.deepEqual(set.map((s) => s.address), ["127.0.0.1"], "only the bindable address is up");
			assert.deepEqual(remoteListenerState().map((s) => s.address), ["127.0.0.1"]);
		} finally {
			stopRemoteAccess();
		}
	});

	it("rebind is idempotent and converges: unchanged kept, removed stopped, added started", async () => {
		const plan = [{ address: "127.0.0.1", name: "loopback", kind: "loopback" as const }];
		await convergeListenerSet(plan, 0);
		const [kept] = remoteListenerState();
		assert.ok(kept);
		// Same plan, same port: the SAME server object survives.
		await convergeListenerSet(plan, kept.port);
		assert.deepEqual(remoteListenerState(), [kept], "unchanged listener left alone");
		// Drop loopback from the plan: it stops.
		await convergeListenerSet([], kept.port);
		assert.deepEqual(remoteListenerState(), [], "removed address stopped");
		// A fresh plan (ephemeral again) brings it back at a new port.
		const [fresh] = await convergeListenerSet(plan, 0);
		assert.ok(fresh);
		assert.notEqual(fresh.port, kept.port, "a changed port rebinds");
		stopRemoteAccess();
	});

	it("guest mode refuses to start a listener (decision #49)", async () => {
		const original = process.env.LH_GUEST_MODE;
		process.env.LH_GUEST_MODE = "1";
		try {
			assert.deepEqual(await applyRemoteAccessFromSettings(), []);
			assert.deepEqual(remoteListenerState(), []);
		} finally {
			if (original === undefined) delete process.env.LH_GUEST_MODE;
			else process.env.LH_GUEST_MODE = original;
		}
	});
});

describe("RateLimiter (the per-IP bucket)", () => {
	it("admits up to capacity instantly, then refuses", () => {
		const limiter = new RateLimiter(3, 0);
		assert.equal(limiter.take("ip1", 1000), true);
		assert.equal(limiter.take("ip1", 1000), true);
		assert.equal(limiter.take("ip1", 1000), true);
		assert.equal(limiter.take("ip1", 1001), false);
	});

	it("refills over time (capacity-bounded)", () => {
		const limiter = new RateLimiter(2, 10); // 10 tokens per SECOND (ms clock)
		assert.equal(limiter.take("ip", 0), true);
		assert.equal(limiter.take("ip", 0), true);
		assert.equal(limiter.take("ip", 0), false);
		// 1s elapsed → +10 tokens, capped at 2.
		assert.equal(limiter.take("ip", 1000), true);
		assert.equal(limiter.take("ip", 1000), true);
		assert.equal(limiter.take("ip", 1000), false);
	});

	it("keys are independent", () => {
		const limiter = new RateLimiter(1, 0);
		assert.equal(limiter.take("a", 0), true);
		assert.equal(limiter.take("b", 0), true);
		assert.equal(limiter.take("a", 1), false);
	});
});

describe("pairing + device auth (the registry)", () => {
	it("a wrong pairing token pairs nothing", () => {
		assert.equal(pairDevice("nope", "Phone"), null);
	});

	it("the real pairing token mints a device whose token authenticates", () => {
		const { pairingToken } = remoteAccessStatus();
		const result = pairDevice(pairingToken, "Pixel Tablet");
		assert.ok(result);
		assert.match(result!.device.id, /^dev_[0-9a-f]{16}$/);
		assert.equal(isDeviceTokenPresented(result!.token), true);
		assert.equal(isDeviceTokenPresented("junk"), false);
		assert.equal(isDeviceTokenPresented(null), false);
		// The device token itself is NOT on disk — only its hash.
		const raw = fs.readFileSync(path.join(process.env.LH_DATA_DIR!, "remote-access.json"), "utf8");
		assert.ok(!raw.includes(result!.token), "device tokens never touch disk");
		assert.ok(raw.includes(result!.device.tokenHash.slice(0, 12)), "the hash does");
		// The file holds the plaintext pairing token: owner-only mode.
		const mode = fs.statSync(path.join(process.env.LH_DATA_DIR!, "remote-access.json")).mode;
		assert.equal(mode & 0o077, 0, "no group or other bits");
	});

	it("revoke kills the credential immediately", () => {
		const { pairingToken } = remoteAccessStatus();
		const { device, token } = pairDevice(pairingToken, "Old Phone")!;
		assert.equal(isDeviceTokenPresented(token), true);
		assert.equal(revokeDevice(device.id), true);
		assert.equal(isDeviceTokenPresented(token), false);
		assert.equal(revokeDevice(device.id), false, "double revoke is a no-op");
	});

	it("honours a revocation written to remote-access.json from another process", () => {
		const { pairingToken } = remoteAccessStatus();
		const { device, token } = pairDevice(pairingToken, "Elsewhere")!;
		assert.equal(isDeviceTokenPresented(token), true, "cached as live");

		// Another process (an edit, a restored backup) drops the device.
		const file = path.join(process.env.LH_DATA_DIR!, "remote-access.json");
		const ledger = JSON.parse(fs.readFileSync(file, "utf8")) as { devices: { id: string }[] };
		ledger.devices = ledger.devices.filter((entry) => entry.id !== device.id);
		fs.writeFileSync(file, JSON.stringify(ledger), "utf8");
		const later = new Date(Date.now() + 5_000);
		fs.utimesSync(file, later, later);

		assert.equal(isDeviceTokenPresented(token), false, "the file is the truth, no restart");
	});

	it("regenerating the pairing token invalidates the old one (devices stay)", () => {
		const old = remoteAccessStatus().pairingToken;
		const { token } = pairDevice(old, "Kept Device")!;
		const fresh = regeneratePairingToken();
		assert.notEqual(fresh, old);
		assert.equal(pairDevice(old, "Late Device"), null);
		assert.equal(isDeviceTokenPresented(token), true, "existing devices survive a rotation");
	});
});

describe("presentedCredential (cookie / bearer / query)", () => {
	const url = (query = "") => new URL(`http://h/${query}`);

	it("reads the device cookie first", () => {
		assert.equal(
			presentedCredential({ cookie: "other=x; lh_device=abc; more=y" }, url()),
			"abc",
		);
	});

	it("then the Authorization bearer", () => {
		assert.equal(presentedCredential({ authorization: "Bearer tok123" }, url()), "tok123");
	});

	it("then ?access_token= (the EventSource seam)", () => {
		assert.equal(presentedCredential({}, url("?access_token=q7")), "q7");
		assert.equal(presentedCredential({}, url()), null);
	});
});

describe("pairingPageHtml (the one unauthenticated page)", () => {
	it("is a self-contained pairing form", () => {
		const html = pairingPageHtml("http://100.64.0.1:3081");
		assert.ok(html.includes("Pair with LearnHarness Waffle"));
		assert.ok(html.includes('fetch("/api/pair"'));
		assert.ok(html.includes('URLSearchParams(location.search).get("key")'), "QR key prefill");
		assert.ok(html.includes("http://100.64.0.1:3081"));
	});
});
