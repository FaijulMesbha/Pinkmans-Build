/**
 * POST /api/pair — the remote-device pairing door (WAFFLE M3,
 * docs/waffle.md #13). UNAUTHENTICATED by design: this is the one way IN,
 * gated by the host-only pairing token (the QR's payload). A successful
 * pair mints a device record (token stored hashed server-side) and sets
 * the `lh_device` cookie — from then on the device authenticates every
 * request (fetch AND EventSource) automatically at the remote listener.
 *
 * Reachable ONLY through the remote listener's single allowlisted door —
 * over loopback there is no reason to pair with yourself (the listener
 * proxies this path through; direct local callers can hit it too, it is
 * harmless: it needs the pairing token, which they already have).
 *
 *   POST {name?, pairingToken} → 200 {deviceId, name} + Set-Cookie
 *                               → 403 wrong pairing token
 *                               → 400 bad shape
 */
import { DEVICE_COOKIE, kindFromUserAgent, pairDevice } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	const body: unknown = await request.json().catch(() => null);
	if (typeof body !== "object" || body === null) {
		return Response.json({ error: "invalid JSON body" }, { status: 400 });
	}
	const { name, pairingToken } = body as { name?: unknown; pairingToken?: unknown };
	if (typeof pairingToken !== "string" || pairingToken.length === 0) {
		return Response.json({ error: "pairingToken is required" }, { status: 400 });
	}
	// The map's glyph, learned once at pairing: the phone app and mobile
	// browsers say what they are; an ambiguous UA stays a generic device.
	const kind = kindFromUserAgent(request.headers.get("user-agent"));
	const result = pairDevice(pairingToken, typeof name === "string" ? name : "Device", kind);
	if (!result) {
		return Response.json({ error: "wrong pairing token" }, { status: 403 });
	}
	// The public listener marks an HTTPS-terminated request with x-lh-https:
	// only then does the cookie gain Secure (over the plain-HTTP tailnet
	// listener a Secure cookie would simply be dropped by the browser).
	const secure = request.headers.get("x-lh-https") === "1" ? "; Secure" : "";
	return new Response(JSON.stringify({ deviceId: result.device.id, name: result.device.name }), {
		status: 200,
		headers: {
			"content-type": "application/json",
			// The device credential. HttpOnly (never read by page JS — the
			// browser attaches it automatically), SameSite=Lax, one year.
			"set-cookie": `${DEVICE_COOKIE}=${result.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`,
		},
	});
}
