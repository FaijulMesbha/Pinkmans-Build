/**
 * Remote device access (WAFFLE M3, docs/waffle.md #13) — the sync host.
 *
 * ARCHITECTURE (the load-bearing decision): the Next server itself ALWAYS
 * binds 127.0.0.1 (electron/main.cjs's law — a hard fork invariant). When
 * remote access is enabled (the factory default: the desktop AppImage IS the
 * host), this module starts a SET of small reverse listeners, one per
 * chosen PRIVATE interface — never 0.0.0.0 — each running the same request
 * handler:
 *
 *   1. rate-limits per client IP (a pure token bucket),
 *   2. authenticates every request — a paired device's bearer token via
 *      cookie (`lh_device`), `Authorization: Bearer`, or `?access_token=`
 *      (the last for EventSource, which cannot set headers),
 *   3. serves ONE unauthenticated door — `POST /api/pair` with the
 *      pairing token — and ONE unauthenticated page — the inline pairing
 *      screen for browser navigations without a device cookie,
 *   4. proxies everything else, verbatim and streamed, to the local
 *      Next server on loopback. SSE passes through untouched (the client
 *      cookie authenticates EventSource automatically).
 *
 * The bind set (bindPlan): loopback 127.0.0.1 (a stable local URL for the
 * display bridge and other local tools), EVERY Tailscale IPv4, and — when
 * LAN is allowed — every RFC1918 IPv4. An explicit interfaceAddress
 * setting narrows the private set to exactly that address (plus loopback).
 * One address failing to bind (EADDRINUSE, a vanished interface) is logged
 * and leaves the others up: boot never hangs or crashes on it.
 *
 * Security posture: device tokens are 24-byte random hexes stored ONLY as
 * sha256 hashes in data/remote-access.json; the pairing token (12 bytes)
 * is host-only knowledge, shown in Settings + the QR, rotatable; a device
 * NEVER sees the pairing token or another device's token. Keys stay on
 * the host by construction — the remote surface is the same app the
 * local user sees, gated at the edge before a byte reaches Next.
 *
 * The desktop capability secret (LH_DESKTOP_API_SECRET) is never accepted
 * from a client: the listener strips any inbound value and, after it has
 * authenticated the request, forwards the host's own secret to loopback
 * Next. The secret never leaves the host.
 *
 * Lifecycle: applyRemoteAccessFromSettings() is idempotent — called at
 * boot (src/instrumentation.ts) and after every remoteAccess settings
 * write; it converges the listener set (stop removed addresses, start
 * added ones, leave unchanged ones alone), disabled → stop everything.
 *
 * PUBLIC MODE (tunnel front): when LH_PUBLIC_PORT is a valid positive
 * integer, the same auth listener is ALSO started on 127.0.0.1:<port> for
 * Tailscale Funnel / Cloudflare Tunnel to proxy into (both tunnels connect
 * from the same machine, to a loopback port). That copy trusts the first
 * x-forwarded-for hop as the client IP, builds the pairing page's origin
 * from the forwarded host/proto, and marks HTTPS-terminated requests with
 * x-lh-https so the pair route can issue a Secure cookie. It is bound to
 * loopback ONLY — never 0.0.0.0, never a LAN/public address.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import type { IncomingMessage, ServerResponse } from "node:http";
import { REMOTE_ACCESS_FILE } from "../../config.ts";
import type { RemoteAccessSettings } from "../core";
import { effectiveSettings } from "./stores";
import { isGuestMode } from "./guest.ts";

/** The cookie the pair endpoint sets; the proxy reads it back. */
export const DEVICE_COOKIE = "lh_device";
/** Rate limit: burst capacity per client IP. */
const RATE_CAPACITY = 240;
/** Rate limit: sustained refill per second (720 requests/minute). */
const RATE_REFILL_PER_SECOND = 12;
/** The GLOBAL pair-door bucket: a burst of 30, refilling one every two
 *  seconds (30/minute). Deliberately independent of the per-IP bucket so
 *  rotating source addresses cannot extend a brute-force attempt. */
const PAIR_RATE_CAPACITY = 30;
const PAIR_RATE_REFILL_PER_SECOND = 0.5;
/** How often throttled lastSeen updates flush to disk. */
const LAST_SEEN_FLUSH_MS = 60_000;

// ─── Registry (data/remote-access.json) ──────────────────────────────────────

/** The device map's glyph choice. Derived at pairing from the User-Agent;
 *  records paired before this field existed read as "device". */
export type RemoteDeviceKind = "phone" | "tablet" | "laptop" | "desktop" | "device";

/** Which upstream a device's traffic takes (the guest-session wave,
 *  2026-11-03): "owner" devices land on the app the owner sees; "guest"
 *  devices are proxied to the SECOND app process (LH_GUEST_PORT) — an
 *  isolated data dir, the shared API keys, a pruned LearnHarness menu.
 *  The role is decided ENTIRELY by which pairing token the device presented
 *  (the owner's vs the guest invite's); a client can never self-assign. */
export type RemoteDeviceRole = "owner" | "guest";

export interface RemoteDeviceRecord {
	/** "dev_" + 8 hex bytes. */
	id: string;
	/** The device's self-chosen display name. */
	name: string;
	/** Optional (absent on pre-map records): the device class for the map. */
	kind?: RemoteDeviceKind;
	/** Optional (absent on pre-guest records): which upstream this device's
	 *  traffic takes. Anything absent reads as "owner". */
	role?: RemoteDeviceRole;
	/** sha256 of the device token — the token itself never touches disk. */
	tokenHash: string;
	createdAt: string;
	lastSeenAt: string | null;
	lastIp: string | null;
}

/** Best-effort device class from a pairing request's User-Agent. The phone
 *  app and mobile browsers identify themselves; the AppImage is Electron on
 *  a desktop OS. Anything ambiguous stays "device" rather than guessing a
 *  glyph the owner would have to correct. */
export function kindFromUserAgent(userAgent: string | null | undefined): RemoteDeviceKind {
	const ua = (userAgent ?? "").toLowerCase();
	// Tablets ONLY by an explicit word: the classic "android without mobile"
	// heuristic misclassifies several vendor WebViews (the owner's Vivo
	// phone UA has no "mobile"), and a wrong glyph is worse than a plain one.
	if (ua.includes("ipad") || ua.includes("tablet") || ua.includes("kindle") || ua.includes("silk") || /sm-x\d/.test(ua)) {
		return "tablet";
	}
	if (ua.includes("iphone") || ua.includes("ipod") || ua.includes("android") || ua.includes("mobile")) return "phone";
	if (ua.includes("electron") || ua.includes("macintosh") || ua.includes("windows") || ua.includes("linux")) return "laptop";
	return "device";
}

interface RemoteRegistry {
	/** The 12-byte hex pairing token — host-only knowledge (Settings + QR). */
	pairingToken: string;
	pairingCreatedAt: string;
	/** The guest invite's own token (guest-session wave): separate secret,
	 *  minted on demand, revocable. Anything paired with it becomes a
	 *  "guest" device — the listener routes its traffic to the guest
	 *  upstream, never the owner's app. */
	guestPairingToken?: string;
	guestPairingCreatedAt?: string;
	devices: RemoteDeviceRecord[];
}

/** Stat identity of the file the cache was read from / written as. */
interface RegistryStamp {
	mtimeMs: number;
	size: number;
	ino: number;
}

function statRegistry(): RegistryStamp | null {
	try {
		const stat = fs.statSync(REMOTE_ACCESS_FILE);
		return { mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino };
	} catch {
		return null;
	}
}

function sameStamp(a: RegistryStamp | null, b: RegistryStamp | null): boolean {
	if (a === null || b === null) return a === b;
	return a.mtimeMs === b.mtimeMs && a.size === b.size && a.ino === b.ino;
}

/**
 * The cached ledger, re-read whenever remote-access.json changed on disk.
 *
 * The file is the truth: a revoke (an unflushed lastSeen write from before
 * it must not resurrect the device, an edit from another process, a restored
 * backup) replaces the cache, so a revoked token stops authenticating on the
 * next request and a paired one starts — no restart. The check is one `stat`
 * per call, so the read path stays fast.
 */
function loadRegistry(): RemoteRegistry {
	if (singleton.registry) {
		// A cache loaded without a file (first boot, stat failure) is trusted
		// until it writes; one loaded from a file is re-checked per request.
		if (sameStamp(statRegistry(), singleton.registryStamp)) return singleton.registry;
		// (A vanished file re-mints below, never resurrects the cache.)
		singleton.registry = null;
	}
	// Guest process: device pairing is the HOST's (the remote listener mints
	// here on the owner side). Never read or mint a registry in an isolated
	// data dir — a guest-minted pairing token would be a dead secret shown
	// as if it paired something.
	if (isGuestMode()) {
		singleton.registry = { pairingToken: "", pairingCreatedAt: "", devices: [] };
		singleton.registryStamp = null;
		return singleton.registry;
	}
	// Stamp BEFORE the read: a write overlapping it then differs and reloads.
	const stamp = statRegistry();
	try {
		const parsed: unknown = JSON.parse(fs.readFileSync(REMOTE_ACCESS_FILE, "utf8"));
		if (
			typeof parsed === "object" && parsed !== null &&
			typeof (parsed as RemoteRegistry).pairingToken === "string" &&
			Array.isArray((parsed as RemoteRegistry).devices)
		) {
			singleton.registry = parsed as RemoteRegistry;
			singleton.registryStamp = stamp;
			return singleton.registry;
		}
	} catch {
		/* first boot — mint below */
	}
	singleton.registry = { pairingToken: newToken(12), pairingCreatedAt: new Date().toISOString(), devices: [] };
	persistRegistry();
	return singleton.registry;
}

/** Write the cache to disk and record the new file's stamp, so the caller's
 *  own write is not mistaken for someone else's change. */
function persistRegistry(): void {
	if (!singleton.registry) return;
	fs.mkdirSync(REMOTE_ACCESS_FILE.slice(0, REMOTE_ACCESS_FILE.lastIndexOf("/")), { recursive: true });
	const tmp = `${REMOTE_ACCESS_FILE}.tmp-${crypto.randomUUID().slice(0, 8)}`;
	try {
		// The pairing token is a host-only secret: never a world-readable file.
		fs.writeFileSync(tmp, JSON.stringify(singleton.registry, null, "\t"), {
			encoding: "utf-8",
			mode: 0o600,
		});
		fs.renameSync(tmp, REMOTE_ACCESS_FILE);
	} catch (err) {
		try {
			fs.unlinkSync(tmp);
		} catch {
			/* rename won or tmp never existed */
		}
		// Unknown disk state: the next read re-loads from the file.
		singleton.registryStamp = null;
		throw err;
	}
	singleton.registryStamp = statRegistry();
}

/** Fresh random hex token (n bytes → 2n chars). */
function newToken(bytes: number): string {
	return crypto.randomBytes(bytes).toString("hex");
}

const sha256 = (value: string): string => crypto.createHash("sha256").update(value).digest("hex");

/** Constant-time hex-digest comparison. */
function hashesEqual(a: string, b: string): boolean {
	const ba = Buffer.from(a);
	const bb = Buffer.from(b);
	return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** True when the presented credential is a live device token. */
export function isDeviceTokenPresented(token: string | undefined | null): boolean {
	if (!token) return false;
	const hash = sha256(token);
	return loadRegistry().devices.some((d) => hashesEqual(d.tokenHash, hash));
}

/** Pair: verify the pairing token, mint a device. Returns null on a bad
 *  pairing token (the route maps that to 403). The OWNER token pairs owner
 *  devices; the guest invite's token pairs guests — the role is a fact
 *  about WHICH SECRET was presented, never a client-supplied field. */
export function pairDevice(
	pairingToken: string,
	name: string,
	kind: RemoteDeviceKind = "device",
): { device: RemoteDeviceRecord; token: string } | null {
	// Pairing is the host's (the remote listener runs in the owner process).
	if (isGuestMode()) return null;
	const registry = loadRegistry();
	const presented = sha256(pairingToken);
	const isOwner = hashesEqual(presented, sha256(registry.pairingToken));
	const isGuest =
		!isOwner &&
		typeof registry.guestPairingToken === "string" &&
		hashesEqual(presented, sha256(registry.guestPairingToken));
	if (!isOwner && !isGuest) return null;
	const token = newToken(24);
	const device: RemoteDeviceRecord = {
		id: `dev_${newToken(8)}`,
		name: name.slice(0, 60) || "Device",
		kind,
		role: isGuest ? "guest" : "owner",
		tokenHash: sha256(token),
		createdAt: new Date().toISOString(),
		lastSeenAt: new Date().toISOString(),
		lastIp: null,
	};
	registry.devices.push(device);
	persistRegistry();
	return { device, token };
}

/** Mint (or return the existing) guest invite token. Idempotent: the same
 *  invite keeps working until revoked, so re-opening the card never orphans
 *  a link already sent to the guest. */
export function createGuestInvite(): string {
	const registry = loadRegistry();
	if (typeof registry.guestPairingToken !== "string") {
		registry.guestPairingToken = newToken(12);
		registry.guestPairingCreatedAt = new Date().toISOString();
		persistRegistry();
	}
	return registry.guestPairingToken;
}

/** Delete the guest invite — every outstanding guest link dies with it
 *  (pairing with it 403s from now on). Already-paired guest devices are
 *  untouched; revoke those individually. */
export function revokeGuestInvite(): boolean {
	const registry = loadRegistry();
	if (typeof registry.guestPairingToken !== "string") return false;
	delete registry.guestPairingToken;
	delete registry.guestPairingCreatedAt;
	persistRegistry();
	return true;
}

/** Revoke one device (its token stops authenticating immediately). */
export function revokeDevice(deviceId: string): boolean {
	const registry = loadRegistry();
	const before = registry.devices.length;
	registry.devices = registry.devices.filter((d) => d.id !== deviceId);
	const changed = registry.devices.length !== before;
	if (changed) persistRegistry();
	return changed;
}

/** Rotate the pairing token (the old QR/pairing URL dies with it). */
export function regeneratePairingToken(): string {
	const registry = loadRegistry();
	registry.pairingToken = newToken(12);
	registry.pairingCreatedAt = new Date().toISOString();
	persistRegistry();
	return registry.pairingToken;
}

/** The settings-facing view: the pairing token in PLAINTEXT (this module
 *  is host-only — the /api/remote-access route refuses forwarded
 *  requests) plus the device list. */
export function remoteAccessStatus(): {
	pairingToken: string;
	pairingCreatedAt: string;
	guestPairingToken: string | null;
	devices: RemoteDeviceRecord[];
} {
	const registry = loadRegistry();
	// The guest owns no devices: the host's registry is the only ledger.
	if (isGuestMode()) {
		return { pairingToken: "", pairingCreatedAt: "", guestPairingToken: null, devices: [] };
	}
	return {
		pairingToken: registry.pairingToken,
		pairingCreatedAt: registry.pairingCreatedAt,
		guestPairingToken: registry.guestPairingToken ?? null,
		devices: registry.devices.map((d) => ({ ...d })),
	};
}

/** Green for a device seen inside this window, grey otherwise. Two
 *  throttled flush intervals (60 s each) tolerate a browser that idles
 *  between event streams without misreporting it as gone. */
export const DEVICE_ONLINE_WINDOW_MS = 120_000;

/** Live per-request presence (id → ISO), the un-flushed half of lastSeen.
 *  Deliberately in-memory: a process restart makes every device grey until
 *  it next polls, which is the honest answer. */
export function remoteDevicePresence(): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [id, seen] of singleton.seen) out[id] = seen.at;
	return out;
}

/** The device map's whole input, without secrets: who is on this host, when
 *  each device last spoke, and whether that was recently enough to be green.
 *  Safe for paired clients too — no token, no pairing token. */
export function remoteDeviceTopology(now: number = Date.now()): {
	devices: Array<RemoteDeviceRecord & { online: boolean }>;
} {
	const live = remoteDevicePresence();
	return {
		devices: loadRegistry()
			.devices.map((device) => {
				const last = live[device.id] ?? device.lastSeenAt;
				const online = last !== null && now - new Date(last).getTime() < DEVICE_ONLINE_WINDOW_MS;
				return { ...device, online };
			})
			.sort((a, b) => a.name.localeCompare(b.name)),
	};
}

// ─── Interface candidates (private only — never 0.0.0.0, never WAN) ─────────

export interface InterfaceCandidate {
	address: string;
	/** The OS interface name (tailscale0, wlan0, …) or "loopback". */
	name: string;
	kind: "tailscale" | "lan" | "loopback";
}

/** Which class an address belongs to (the Devices map's labels). */
export function addressKind(address: string): InterfaceCandidate["kind"] {
	if (address === LOCAL_HOST) return "loopback";
	return isCgnat(address) ? "tailscale" : "lan";
}

/** The bound listeners as {address, port, kind} — one pairing URL each. */
export function remoteListenerState(): Array<{ address: string; port: number; kind: InterfaceCandidate["kind"] }> {
	return [...singleton.active.values()].map((active) => ({
		address: active.address,
		port: active.port,
		kind: addressKind(active.address),
	}));
}

/** CGNAT 100.64/10 — Tailscale's address range (a node is only reachable
 *  inside the tailnet, which is exactly the point). */
export function isCgnat(ip: string): boolean {
	const m = /^100\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
	if (!m) return false;
	const second = Number(m[1]);
	return second >= 64 && second <= 127;
}

export function isPrivateLan(ip: string): boolean {
	return (
		/^10\.\d+\.\d+\.\d+$/.test(ip) ||
		/^192\.168\.\d+\.\d+$/.test(ip) ||
		/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(ip)
	);
}

/** A plain dotted-quad IPv4 literal (no CIDR, no name). */
export function isIPv4Literal(value: string): boolean {
	const parts = value.split(".");
	return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

/** The bindable PRIVATE interfaces of this machine, Tailscale first.
 *  IPv4 only (v1 scope — the pairing URL is an IPv4 literal; a v6-only
	*  tailnet still works if the node publishes a v4 address, which
	*  Tailscale always does). LAN candidates are opt-in: the server module
	*  resolves remoteAccess.allowLan (default true; LH_REMOTE_ALLOW_LAN=1
	*  forces it on for the tests/older callers) and passes it as `allowLan`
	*  — absent, only that env var opts in. Tailscale / CGNAT is always
	*  offered. */
export function interfaceCandidates(
	interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
	allowLan: boolean = process.env.LH_REMOTE_ALLOW_LAN === "1",
): InterfaceCandidate[] {
	const out: InterfaceCandidate[] = [];
	for (const [name, infos] of Object.entries(interfaces)) {
		for (const info of infos ?? []) {
			if (info.family !== "IPv4" || info.internal) continue;
			const address = info.address;
			if (name.toLowerCase().startsWith("tailscale") || isCgnat(address)) {
				out.push({ address, name, kind: "tailscale" });
			} else if (allowLan && isPrivateLan(address)) {
				out.push({ address, name, kind: "lan" });
			}
			// Anything else (public WAN, docker bridges with odd addresses,
			// link-local) is NOT offered — the list is bindable-safe by
			// construction, so no user pick can ever expose 0.0.0.0 or a
			// routable address.
		}
	}
	const kindOrder: Record<InterfaceCandidate["kind"], number> = { tailscale: 0, lan: 1, loopback: 2 };
	return out.sort(
		(a, b) => kindOrder[a.kind] - kindOrder[b.kind] || a.name.localeCompare(b.name) || a.address.localeCompare(b.address),
	);
}

/** THE BIND SET — every address the listener set should be bound to.
 *  Loopback is ALWAYS first (a stable local URL for the display bridge and
 *  local tools), then every Tailscale address, then every LAN address when
 *  `allowLan`. An explicit `interfaceAddress` narrows the PRIVATE set to
 *  exactly that address (still plus loopback); a pick that is not a private
 *  IPv4 literal drops to the auto set. Deduped and ordered by kind. */
export function bindPlan(
	section: Pick<RemoteAccessSettings, "interfaceAddress" | "allowLan">,
	candidates: InterfaceCandidate[],
	allowLan: boolean = true,
): InterfaceCandidate[] {
	const pick = section.interfaceAddress;
	const privateSet =
		pick && isIPv4Literal(pick) && (isCgnat(pick) || isPrivateLan(pick))
			? candidates.some((c) => c.address === pick)
				? candidates.filter((c) => c.address === pick)
				: []
			: candidates;
	const out: InterfaceCandidate[] = [{ address: LOCAL_HOST, name: "loopback", kind: "loopback" }];
	const seen = new Set<string>([LOCAL_HOST]);
	for (const candidate of privateSet) {
		if (!allowLan && candidate.kind === "lan") continue;
		if (seen.has(candidate.address)) continue;
		seen.add(candidate.address);
		out.push(candidate);
	}
	return out;
}

// ─── Rate limiting (pure, testable) ─────────────────────────────────────────

/** A refilling token bucket per key. Deterministic off the clock passed
 *  in (tests inject time; production passes Date.now()). */
export class RateLimiter {
	private buckets = new Map<string, { tokens: number; last: number }>();

	constructor(
		private readonly capacity: number,
		private readonly refillPerSecond: number,
	) {}

	/** Take one token for `key`; false = over the limit (caller 429s). */
	take(key: string, now: number = Date.now()): boolean {
		const bucket = this.buckets.get(key) ?? { tokens: this.capacity, last: now };
		const elapsed = Math.max(0, now - bucket.last) / 1000;
		bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsed * this.refillPerSecond);
		bucket.last = now;
		if (bucket.tokens < 1) {
			this.buckets.set(key, bucket);
			return false;
		}
		bucket.tokens -= 1;
		this.buckets.set(key, bucket);
		return true;
	}
}

// ─── Process-wide singletons (the Turbopack duplication guard) ───────────────
//
// This module reaches the server through TWO separate chunk graphs — the
// instrumentation's dynamic import (boot) and the routes' static barrel
// import (request paths). Bundled twice, module-level `let` state would
// split: a listener started at boot would be invisible to the status
// route, a device paired through /api/pair invisible to the auth check.
// The singletons therefore live ONCE on globalThis.
interface RemoteAccessGlobals {
	/** The private listener SET, keyed by bound address (loopback, every
	 *  Tailscale IPv4, every allowed LAN IPv4). */
	active: Map<string, ActiveListener>;
	/** The PUBLIC listener (LH_PUBLIC_PORT): a SECOND copy of the same auth
	 *  listener, bound to loopback only, for a tunnel (Tailscale Funnel /
	 *  Cloudflare Tunnel) to reverse-proxy into. Optional and off by
	 *  default; shares the registry, seen map and rate limiter above. */
	publicActive: ActiveListener | null;
	registry: RemoteRegistry | null;
	/** The file's stat identity when `registry` was read from / written as. */
	registryStamp: RegistryStamp | null;
	seen: Map<string, { at: string; ip: string }>;
	limiter: RateLimiter;
	/** The GLOBAL brute-force guard for POST /api/pair (one bucket for the
	 *  whole host): the per-IP limiter alone cannot stop a botnet rotating
	 *  addresses against the pairing token. */
	pairLimiter: RateLimiter;
}
const globals = globalThis as { __lhRemoteAccess?: RemoteAccessGlobals };
const singleton: RemoteAccessGlobals = (globals.__lhRemoteAccess ??= {
	active: new Map(),
	publicActive: null,
	registry: null,
	registryStamp: null,
	seen: new Map(),
	limiter: new RateLimiter(RATE_CAPACITY, RATE_REFILL_PER_SECOND),
	pairLimiter: new RateLimiter(PAIR_RATE_CAPACITY, PAIR_RATE_REFILL_PER_SECOND),
});
// A global left by an older bundle graph may predate the set/public fields
// (the pre-multi-interface `active` was a single listener).
if (!(singleton.active instanceof Map)) singleton.active = new Map();
singleton.publicActive ??= null;
singleton.pairLimiter ??= new RateLimiter(PAIR_RATE_CAPACITY, PAIR_RATE_REFILL_PER_SECOND);

// ─── The listener lifecycle ──────────────────────────────────────────────────

interface ActiveListener {
	server: http.Server;
	address: string;
	port: number;
	seenFlushTimer: ReturnType<typeof setInterval> | null;
}

/** What one bound listener needs at request time: where it is, and whether
 *  it is the PUBLIC (loopback tunnel front) copy — the request path differs
 *  by mode (forwarded client IP / forwarded origin / HTTPS termination). */
interface ListenerConfig {
	address: string;
	port: number;
	publicMode: boolean;
}

/** TEST SEAM (never a settings surface): swap the singleton limiter so
 *  tests can reach the 429 path in milliseconds instead of hundreds of
 *  requests. */
export function setRateLimiterForTest(replacement: RateLimiter): void {
	singleton.limiter = replacement;
}

/** TEST SEAM: swap the GLOBAL pair-door bucket (same rationale). */
export function setPairRateLimiterForTest(replacement: RateLimiter): void {
	singleton.pairLimiter = replacement;
}
/** The upstream (local Next) port. Electron passes PORT; standalone dev
 *  defaults to 3000. */
function localPort(): number {
	const raw = Number(process.env.PORT);
	return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 3000;
}

/** The guest app's port (LH_GUEST_PORT — the guest-session wave). Null when
 *  unset/invalid: guest traffic then 503s with a clear error instead of
 *  landing on the owner's app. Read per request — the env is deployment
 *  truth, and a main server without the var simply has no guest floor. */
export function guestUpstreamPort(): number | null {
	const raw = Number(process.env.LH_GUEST_PORT);
	return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : null;
}

/** The local bind — always loopback, the architecture's whole point. */
const LOCAL_HOST = "127.0.0.1";
/** The PUBLIC listener's bind: loopback ONLY. A tunnel (Tailscale Funnel,
 *  Cloudflare Tunnel) proxies to a loopback port from the same machine;
 *  binding anything else here would be the very exposure the tunnel exists
 *  to avoid. */
const PUBLIC_HOST = "127.0.0.1";

/** The public listener's configured port (LH_PUBLIC_PORT), when valid.
 *  Unset/invalid = no public listener (exactly the pre-tunnel behavior). */
function publicPortFromEnv(): number | null {
	const raw = process.env.LH_PUBLIC_PORT;
	if (typeof raw !== "string" || raw.trim() === "") return null;
	const n = Number(raw);
	return Number.isInteger(n) && n > 0 ? n : null;
}

/** The configured public origin (LH_PUBLIC_ORIGIN), trailing slashes
 *  stripped. Display/QR/health only — NEVER an auth input. */
export function publicOrigin(): string | null {
	const raw = process.env.LH_PUBLIC_ORIGIN;
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim().replace(/\/+$/, "");
	return trimmed.length > 0 ? trimmed : null;
}

/** Extract the presented device credential from a request: cookie first
 *  (browsers attach it to EVERY request incl. EventSource), then the
 *  Authorization header, then ?access_token= (EventSource's seam). */
export function presentedCredential(
	headers: Pick<IncomingMessage["headers"], "cookie" | "authorization">,
	url: URL,
): string | null {
	const cookie = headers.cookie;
	if (cookie) {
		for (const part of cookie.split(";")) {
			const [name, ...rest] = part.trim().split("=");
			if (name === DEVICE_COOKIE) return decodeURIComponent(rest.join("="));
		}
	}
	const auth = headers.authorization;
	if (auth?.startsWith("Bearer ")) return auth.slice("Bearer ".length);
	const query = url.searchParams.get("access_token");
	return query && query.length > 0 ? query : null;
}

/** The inline pairing screen — the ONE unauthenticated page. Served for
 *  browser navigations (Accept: text/html) without a device cookie. The
 *  QR pairing URL is this origin with ?key=<pairingToken>; the page
 *  pre-fills from it. Deliberately tiny + dependency-free. */
export function pairingPageHtml(origin: string): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pair with LearnHarness Waffle</title>
<style>
	:root { color-scheme: dark; }
	body { margin: 0; min-height: 100vh; display: grid; place-items: center;
		background: #000000; color: #e7e5e4; font-family: system-ui, sans-serif; }
	main { width: min(92vw, 26rem); padding: 2rem; border-radius: 1rem;
		background: #1c1c1c; border: 1px solid #333; }
	h1 { font-size: 1.1rem; margin: 0 0 .25rem; }
	p { color: #a8a29e; font-size: .85rem; margin: .25rem 0 1rem; }
	label { display: block; font-size: .75rem; color: #a8a29e; margin: .75rem 0 .25rem; }
	input { width: 100%; box-sizing: border-box; padding: .6rem .7rem; border-radius: .5rem;
		border: 1px solid #444; background: #141414; color: inherit; font-size: 1rem; }
	button { margin-top: 1.25rem; width: 100%; padding: .7rem; border: 0; border-radius: .5rem;
		background: #f5b841; color: #1c1917; font-weight: 700; font-size: .95rem; cursor: pointer; }
	#err { color: #f87171; font-size: .8rem; min-height: 1.2rem; margin-top: .75rem; }
	.install { color: #f5b841; }
	a { color: #f5b841; font-size: .9rem; }
</style>
</head>
<body>
<main>
	<h1>Pair with LearnHarness Waffle</h1>
	<p>Enter the pairing token from the host's Settings → Devices (or open the scanned QR link — the token arrives in it).</p>
	<form id="f">
		<label for="name">Device name</label>
		<input id="name" name="name" autocomplete="off" placeholder="Pixel Tablet">
		<label for="key">Pairing token</label>
		<input id="key" name="key" autocomplete="off" spellcheck="false" placeholder="pairing token">
		<button type="submit">Pair this device</button>
		<div id="err"></div>
	</form>
	<script>
		function escapeHtml(s) {
			return s.replace(/[&<>"']/g, function (c) {
				return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
			});
		}
		function installedView(name) {
			// Segment 27.3: after a successful pair the page names the device it
			// just paired and tells it how to become an app. A browser window
			// (display-mode: standalone is false) gets Chrome's install path;
			// an already-installed one is told it is done. Plain HTML, no
			// framework, no second file.
			var standalone =
				(window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
				navigator.standalone === true;
			var hint = standalone
				? "Installed — open from your home screen."
				: "To install it as an app: Chrome \u22ee \u2192 Install app.";
			document.querySelector("main").innerHTML =
				"<h1>Paired \u2014 " + escapeHtml(name) + "</h1>" +
				"<p>This device now talks to the host through its private listener.</p>" +
				"<p class=\\"install\\">" + hint + "</p>" +
				"<a id=\\"open\\" href=\\"/\\">Open Waffle</a>";
		}
		const key = new URLSearchParams(location.search).get("key");
		if (key) document.getElementById("key").value = key;
		document.getElementById("f").addEventListener("submit", async (e) => {
			e.preventDefault();
			const err = document.getElementById("err");
			err.textContent = "";
			try {
				const res = await fetch("/api/pair", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						name: document.getElementById("name").value.trim() || "Device",
						pairingToken: document.getElementById("key").value.trim(),
					}),
				});
				if (res.ok) {
					installedView(document.getElementById("name").value.trim() || "Device");
					return;
				}
				err.textContent = res.status === 403 ? "Wrong pairing token." : "Pairing failed (" + res.status + ").";
			} catch { err.textContent = "Could not reach the host."; }
		});
	</script>
</main>
<!-- ${origin} -->
</body>
</html>`;
}

/** Bind one listener and resolve with its live state. Shared by the
 *  tailnet listener and the public (loopback) listener: both use the same
 *  request path, only ListenerConfig.publicMode differs. Never rejects: a
 *  bind failure resolves null (a later error on a live listener is not a
 *  boot failure). Port 0 = ephemeral (tests); the BOUND port is the truth. */
function bindListener(address: string, port: number, publicMode: boolean): Promise<ActiveListener | null> {
	loadRegistry(); // warm the cache before the first request
	const config: ListenerConfig = { address, port, publicMode };
	const server = http.createServer((req, res) => {
		void handle(req, res, config);
	});
	let resolvePromise!: (value: ActiveListener | null) => void;
	let settled = false;
	const settle = (value: ActiveListener | null): void => {
		if (settled) return;
		settled = true;
		resolvePromise(value);
	};
	server.on("error", (err) => {
		console.error(`[remote-access] ${publicMode ? "public " : ""}listener error on ${address}:${port}:`, err);
		if (settled) return; // a later error on a live listener is not a boot failure
		// A failed bind never reaches the listen callback: settle it here so
		// boot (and the settings PUT) does not await forever.
		try {
			server.close();
		} catch {
			/* already closed */
		}
		settle(null);
	});
	const promise = new Promise<ActiveListener | null>((resolve) => {
		resolvePromise = resolve;
	});
	server.listen(port, address, () => {
		const addr = server.address();
		const boundPort = typeof addr === "object" && addr !== null ? addr.port : port;
		config.port = boundPort;
		const seenFlushTimer = setInterval(flushSeen, LAST_SEEN_FLUSH_MS);
		if (typeof seenFlushTimer.unref === "function") seenFlushTimer.unref();
		settle({ server, address, port: boundPort, seenFlushTimer });
	});
	return promise;
}

/** LAN allowed: the settings section wins (factory TRUE — this machine is
 *  the host); LH_REMOTE_ALLOW_LAN=1 (electron/main.cjs passes it) still
 *  forces it on for an env-only launch. */
function lanAllowed(section: Pick<RemoteAccessSettings, "allowLan">): boolean {
	return section.allowLan !== false || process.env.LH_REMOTE_ALLOW_LAN === "1";
}

/** Converge the private listener SET to `plan` (idempotent): an unchanged
 *  address:port is left alone, a removed address is stopped, a new one is
 *  bound. Every bind runs in parallel; a failure (EADDRINUSE, a vanished
 *  address) is logged and leaves the other listeners up — this never
 *  rejects and never hangs: boot awaits it. */
export async function convergeListenerSet(
	plan: InterfaceCandidate[],
	port: number,
): Promise<{ address: string; port: number }[]> {
	const wanted = new Set(plan.map((c) => c.address));
	for (const [address, active] of [...singleton.active]) {
		if (wanted.has(address) && active.port === port) continue;
		closeListener(address);
	}
	const started = await Promise.all(
		plan.map(async (candidate) => {
			const current = singleton.active.get(candidate.address);
			if (current && current.port === port) return current;
			const active = await bindListener(candidate.address, port, false);
			if (!active) {
				console.error(`[remote-access] could not bind ${candidate.address}:${port} (${candidate.kind}) — other listeners stay up`);
				return null;
			}
			singleton.active.set(candidate.address, active);
			console.info(`[remote-access] listening on http://${active.address}:${active.port} (${candidate.kind} — ${candidate.name})`);
			return active;
		}),
	);
	return started
		.filter((active): active is ActiveListener => active !== null)
		.map((active) => ({ address: active.address, port: active.port }));
}

/** Start the private listener set for a settings section (idempotent).
 *  Resolves the bound listeners (empty when nothing bound — stays
 *  local-only). Candidates are injectable for tests. */
export async function startRemoteAccess(
	section: RemoteAccessSettings,
	candidates: InterfaceCandidate[] = interfaceCandidates(undefined, section.allowLan !== false),
): Promise<{ address: string; port: number }[]> {
	const plan = bindPlan(section, candidates, lanAllowed(section));
	return convergeListenerSet(plan, section.port ?? 3081);
}

/** Start the PUBLIC listener on 127.0.0.1:<port> (idempotent per port).
 *  This is the same auth listener, for a tunnel to reverse-proxy into;
 *  it is never bound to anything but loopback. Resolves null on a failed
 *  bind (logged) — the caller must never let that fail boot. */
export async function startPublicListener(port: number): Promise<{ address: string; port: number } | null> {
	if (!Number.isInteger(port) || port < 0) {
		console.error(`[remote-access] invalid public port ${port} — public listener not started`);
		return null;
	}
	const current = singleton.publicActive;
	if (current && current.address === PUBLIC_HOST && current.port === port) {
		return { address: current.address, port: current.port };
	}
	stopPublicListener();
	const active = await bindListener(PUBLIC_HOST, port, true);
	if (!active) {
		console.error(`[remote-access] public listener failed to bind ${PUBLIC_HOST}:${port} — tunnel front disabled`);
		return null;
	}
	singleton.publicActive = active;
	console.info(`[remote-access] public listener on http://${active.address}:${active.port} (loopback — tunnel front)`);
	return { address: active.address, port: active.port };
}

/** Stop the public listener only (idempotent). */
function stopPublicListener(): void {
	const active = singleton.publicActive;
	if (!active) return;
	if (active.seenFlushTimer) clearInterval(active.seenFlushTimer);
	try {
		active.server.close();
	} catch {
		/* already closed */
	}
	console.info(`[remote-access] public listener on ${active.address}:${active.port} stopped`);
	singleton.publicActive = null;
}

/** Close ONE private listener by address (idempotent). */
function closeListener(address: string): void {
	const active = singleton.active.get(address);
	if (!active) return;
	singleton.active.delete(address);
	if (active.seenFlushTimer) clearInterval(active.seenFlushTimer);
	try {
		active.server.close();
	} catch {
		/* already closed */
	}
	console.info(`[remote-access] listener on ${active.address}:${active.port} stopped`);
}

/** Stop EVERY private listener plus the public one (idempotent — safe
 *  when nothing is running). */
export function stopRemoteAccess(): void {
	for (const address of [...singleton.active.keys()]) closeListener(address);
	stopPublicListener();
}

/** The public (loopback tunnel front) listener's shape, or null. */
export function publicListenerState(): { address: string; port: number } | null {
	const active = singleton.publicActive;
	return active ? { address: active.address, port: active.port } : null;
}

/** The public URL to advertise: the configured origin while the public
 *  listener is actually running, else null. */
export function publicUrl(): string | null {
	return publicListenerState() ? publicOrigin() : null;
}

/** The boot/settings-write application: idempotent converge. Resolves
 *  the bound listener set (empty when local-only). The public listener
 *  is started as a side effect when LH_PUBLIC_PORT is valid, and its
 *  failure NEVER fails boot or stops the private listeners. */
export async function applyRemoteAccessFromSettings(): Promise<{ address: string; port: number }[]> {
	// The guest process must NEVER bind (docs/waffle.md decision #49): the
	// owner's listener already serves the guest surface, and a second bind
	// would expose a private interface from the isolated process. The same
	// reasoning kills the public tunnel front here.
	if (isGuestMode()) {
		stopRemoteAccess();
		return [];
	}
	const section = effectiveSettings().remoteAccess;
	if (!section.enabled) {
		stopRemoteAccess();
		return [];
	}
	const listeners = await startRemoteAccess(section);
	const publicPort = publicPortFromEnv();
	if (publicPort !== null) {
		// Failure is logged inside and swallowed: a busy public port must not
		// take the private listeners (or boot) down with it.
		await startPublicListener(publicPort);
	} else {
		// The env was removed → the tunnel front goes away.
		stopPublicListener();
	}
	return listeners;
}

/** Throttled lastSeen flush (the timer's body + stop-time flush). */
function flushSeen(): void {
	if (singleton.seen.size === 0) return;
	const registry = loadRegistry();
	let touched = false;
	for (const [id, seen] of singleton.seen) {
		const device = registry.devices.find((d) => d.id === id);
		if (device) {
			device.lastSeenAt = seen.at;
			device.lastIp = seen.ip;
			touched = true;
		}
	}
	singleton.seen.clear();
	if (touched) persistRegistry();
}

/** First hop of a (possibly comma-joined) forwarded header value. */
function firstHeaderValue(value: string | string[] | undefined): string {
	const raw = Array.isArray(value) ? value[0] : value;
	return typeof raw === "string" ? (raw.split(",")[0] ?? "").trim() : "";
}

/** The real client address for rate limiting and lastIp. On the PUBLIC
 *  loopback listener the tunnel (Tailscale Funnel / Cloudflare Tunnel) is
 *  the socket peer, so the socket address is the tunnel itself — the first
 *  x-forwarded-for hop is the client. On the tailnet/LAN listener XFF is
 *  never trusted (a remote client could send it); the socket is the truth. */
export function clientAddress(
	publicMode: boolean,
	headers: IncomingMessage["headers"],
	socketAddress: string | undefined,
): string {
	if (publicMode) {
		const first = firstHeaderValue(headers["x-forwarded-for"]);
		if (first) return first;
	}
	return socketAddress ?? "unknown";
}

/** True when this request arrived over an HTTPS-terminated public front. */
function httpsTerminated(config: ListenerConfig, headers: IncomingMessage["headers"]): boolean {
	return config.publicMode && firstHeaderValue(headers["x-forwarded-proto"]).toLowerCase() === "https";
}

/** The origin to print on the pairing page / QR: the forwarded public
 *  origin in public mode, the listener's own http origin on the tailnet. */
function requestOrigin(req: IncomingMessage, config: ListenerConfig): string {
	if (!config.publicMode) return `http://${config.address}:${config.port}`;
	const proto = firstHeaderValue(req.headers["x-forwarded-proto"]).toLowerCase() || "https";
	const host = firstHeaderValue(req.headers.host) || `${config.address}:${config.port}`;
	return `${proto}://${host}`;
}

/** The PWA surface served without a device token (see handle step 2b).
 *  Keep this list exact — a prefix rule would open more than these files. */
export const PUBLIC_ASSETS: ReadonlySet<string> = new Set([
	"/manifest.webmanifest",
	"/favicon.ico",
	"/icons/icon-192.png",
	"/icons/icon-512.png",
	"/icons/icon-maskable-512.png",
]);

/** The one request path: rate limit → auth door → proxy. */
async function handle(req: IncomingMessage, res: ServerResponse, config: ListenerConfig): Promise<void> {
	const socketIp = req.socket.remoteAddress;
	const ip = clientAddress(config.publicMode, req.headers, socketIp);
	// 1. Rate limit BEFORE anything (an unauthenticated flood must not
	//    reach auth work, let alone Next).
	if (!singleton.limiter.take(`${config.address}:${ip}`)) {
		res.writeHead(429, { "content-type": "application/json", "retry-after": "1" });
		res.end(JSON.stringify({ error: "rate limited" }));
		return;
	}
	const url = new URL(req.url ?? "/", `http://${config.address}:${config.port}`);

	// 2. The pairing door: POST /api/pair passes through unauthenticated
	//    (the route itself enforces the pairing token and mints the
	//    device cookie). GET /api/pair is nothing. A GLOBAL bucket sits on
	//    top of the per-IP one here so a botnet rotating addresses cannot
	//    brute-force the pairing token indefinitely.
	if (req.method === "POST" && url.pathname === "/api/pair") {
		if (!singleton.pairLimiter.take("pair")) {
			res.writeHead(429, { "content-type": "application/json", "retry-after": "1" });
			res.end(JSON.stringify({ error: "rate limited" }));
			return;
		}
		proxy(req, res, config);
		return;
	}

	// 2b. STATIC PWA ASSETS (phone install/refresh wave, 2026-11-07): the
	//     manifest, its icons and the favicon are credential-free by
	//     nature — a phone fetches them BEFORE it ever pairs (the browser
	//     install prompt runs on the pairing page), and a 401 there blocks
	//     install/refresh outright. EXACT paths from public/ only: no /api/*
	//     (the pairing door above stays the only route), nothing dynamic.
	if (req.method === "GET" && PUBLIC_ASSETS.has(url.pathname)) {
		proxy(req, res, config, localPort(), false);
		return;
	}

	// 2c. A credential-free liveness probe so another of the owner's
	//     machines can draw this host on its device map (status only —
	//     hostname, platform, uptime; no ledger, no settings). Without it a
	//     laptop running its own AppImage has no way to tell "the host is
	//     up" from "the tailnet is down".
	if (req.method === "GET" && url.pathname === "/api/health") {
		proxy(req, res, config);
		return;
	}

	// 3. Device auth: cookie / bearer / query token against the registry.
	const credential = presentedCredential(req.headers, url);
	const registry = loadRegistry();
	const credentialHash = credential ? sha256(credential) : null;
	const device = credentialHash
		? registry.devices.find((d) => hashesEqual(d.tokenHash, credentialHash))
		: undefined;
	if (device) {
		singleton.seen.set(device.id, { at: new Date().toISOString(), ip });
		// Identity rides downstream for logs/future seams — read-only.
		req.headers["x-lh-device-id"] = device.id;
		// THE GUEST ROUTE (guest-session wave): the device's role — decided
		// at pairing by which token it presented — picks the upstream.
		// Owner devices (and every pre-guest record, role absent) keep the
		// owner's app; guests go to the second process. No LH_GUEST_PORT on
		// the host means the guest floor is off: 503, never a leak onto the
		// owner's app.
		if (device.role === "guest") {
			const guestPort = guestUpstreamPort();
			if (guestPort === null) {
				res.writeHead(503, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: "guest access is not enabled on this host" }));
				return;
			}
			proxy(req, res, config, guestPort);
			return;
		}
		proxy(req, res, config, localPort());
		return;
	}

	// 4. Unauthenticated: exactly one page — the pairing screen, for
	//    browser navigations only. Everything else is a flat 401.
	const accept = req.headers.accept ?? "";
	if (req.method === "GET" && accept.includes("text/html")) {
		const html = pairingPageHtml(requestOrigin(req, config));
		res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
		res.end(html);
		return;
	}
	res.writeHead(401, { "content-type": "application/json" });
	res.end(JSON.stringify({ error: "device not paired" }));
}

/**
 * Stream-proxy to a loopback Next server (the owner's app on PORT, or —
 * for guest-role devices — the guest app on LH_GUEST_PORT). No buffering
 * anywhere: SSE and long polls pass through byte-for-byte (pipe respects
 * backpressure on both legs). Any client-supplied desktop capability secret
 * is stripped, then replaced with the host's own: this listener is the one
 * trusted proxy in front of `proxy.ts`.
 */
function proxy(req: IncomingMessage, res: ServerResponse, config: ListenerConfig, upstreamPort: number = localPort(), trusted: boolean = true): void {
	const headers = { ...req.headers };
	delete headers["x-learnharness-desktop"];
	// The forward MARK is a proxy-private header (Next itself injects the
	// conventional x-forwarded-* headers on EVERY request — direct or not —
	// so those cannot discriminate). Server routes use x-lh-forwarded to
	// stay host-only (the pairing-token surface especially): a request
	// through this door can never pretend to be local, and Next can never
	// make a local one look remote. x-forwarded-for still carries the
	// client chain for logs.
	const clientIp = req.socket.remoteAddress ?? "unknown";
	const existingForwarded = headers["x-forwarded-for"];
	headers["x-forwarded-for"] = existingForwarded
		? `${String(existingForwarded)}, ${clientIp}`
		: clientIp;
	headers["x-lh-forwarded"] = "1";
	// HTTPS termination happens at the tunnel, not here: tell the upstream
	// (the pair route appends ; Secure to the cookie on this signal).
	const https = httpsTerminated(config, req.headers);
	if (https) headers["x-lh-https"] = "1";
	// `proxy.ts` gates EVERY /api/* route on the host's per-launch secret.
	// This listener has already authenticated the device (or accepted the
	// POST /api/pair door, whose route enforces the pairing token), so it
	// is the trusted local proxy and forwards the host's secret itself.
	// `trusted: false` is the credential-free static surface (step 2b):
	// the secret goes to known local files only, never on that path.
	// Read at call time: dev/headless runs without the env var must work.
	const secret = process.env.LH_DESKTOP_API_SECRET;
	if (trusted && secret && secret.length >= 64) headers["x-learnharness-desktop"] = secret;
	headers.host = `127.0.0.1:${upstreamPort}`;
	const upstream = http.request(
		{
			host: LOCAL_HOST,
			port: upstreamPort,
			method: req.method,
			path: req.url,
			headers,
		},
		(upRes) => {
			// An HTTPS front gets HSTS pinned on the response (the tunnel
			// terminates TLS; this header tells the browser to stay on https).
			// SSE: start the response and flush headers BEFORE the first
			// event, so a silent provider cannot leave the client waiting on
			// headers (the body is still piped unbuffered below).
			const isSse = String(upRes.headers["content-type"] ?? "").startsWith("text/event-stream");
			const responseHeaders = {
				...(upRes.headers as http.OutgoingHttpHeaders),
				...(isSse ? { "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" } : {}),
				...(https ? { "strict-transport-security": "max-age=31536000" } : {}),
			};
			res.writeHead(upRes.statusCode ?? 502, responseHeaders);
			if (isSse) res.flushHeaders();
			upRes.pipe(res);
			upRes.on("error", () => res.destroy());
		},
	);
	upstream.on("error", (err) => {
		if (!res.headersSent) {
			res.writeHead(502, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: "host unreachable" }));
		} else {
			res.destroy();
		}
		console.error("[remote-access] proxy error:", err.message);
	});
	req.pipe(upstream);
}
