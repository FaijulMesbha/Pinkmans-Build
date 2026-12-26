/**
 * GET /api/remote-access — the host-side control surface for the remote
 * device listener (WAFFLE M3, docs/waffle.md #13). HOST-ONLY: any request
 * that arrived through the remote proxy carries x-forwarded-for and gets
 * a flat 404 — the pairing token and device ledger never leave the host.
 *
 *   GET   → {enabled, allowLan, port, interfaceAddress, candidates,
 *            listeners, localPort, pairingToken, pairingCreatedAt, devices}
 *   PUT   {action: "regenerate-pairing"}  → rotates the token (old QR dies)
 *   PUT   {action: "revoke", deviceId}    → drops the device
 *   PUT   {action: "apply"}               → re-converge the listener now
 *           (the settings write already applies; this is the manual kick)
 *
 * The enable/disable toggle itself is the remoteAccess SETTINGS section
 * (PUT /api/settings/remoteAccess) — the write path applies the change.
 */
import {
	applyRemoteAccessFromSettings,
	createGuestInvite,
	effectiveSettings,
	guestUpstreamPort,
	interfaceCandidates,
	publicListenerState,
	publicOrigin,
	regeneratePairingToken,
	remoteAccessStatus,
	remoteListenerState,
	revokeDevice,
	revokeGuestInvite,
} from "@/src/server";

export const dynamic = "force-dynamic";

const listenerOrder = { tailscale: 0, lan: 1, loopback: 2 } as const;

/** HOST-ONLY: the proxy stamps x-lh-forwarded on EVERY proxied request —
 *  a header only our listener sets (Next injects the conventional
 *  x-forwarded-* on all requests, local ones included, so those cannot
 *  discriminate). Anything forwarded is blind here — pairing tokens and
 *  the device ledger never leave the host. A remote client could send the
 *  header itself, which only denies it MORE — the failure direction is
 *  always toward host-only. */
function localOnly(headers: Headers): Response | null {
	if (headers.get("x-lh-forwarded") !== null) {
		return Response.json({ error: "not found" }, { status: 404 });
	}
	return null;
}

export async function GET(request: Request) {
	const gate = localOnly(request.headers);
	if (gate) return gate;
	const settings = effectiveSettings().remoteAccess;
	return Response.json({
		enabled: settings.enabled,
		allowLan: settings.allowLan,
		port: settings.port,
		interfaceAddress: settings.interfaceAddress,
		candidates: interfaceCandidates(undefined, settings.allowLan),
		// One entry per BOUND address, Tailscale → LAN → this machine: the
		// Devices section draws one pairing URL + QR per entry.
		listeners: [...remoteListenerState()].sort(
			(a, b) => listenerOrder[a.kind] - listenerOrder[b.kind] || a.address.localeCompare(b.address),
		),
		// The public tunnel front (LH_PUBLIC_PORT): the configured origin
		// (display/QR only) and the loopback listener's shape. Never advertise
		// an origin while the public listener is not actually running — a QR
		// to a dead tunnel would strand the phone.
		publicOrigin: publicListenerState() ? publicOrigin() : null,
		publicListener: publicListenerState(),
		localPort: Number(process.env.PORT) || 3000,
		// The guest floor (guest-session wave): the invite token (null until
		// minted) and whether the host has a guest app to route to at all.
		guestUpstream: guestUpstreamPort(),
		...remoteAccessStatus(),
	});
}

export async function PUT(request: Request) {
	const gate = localOnly(request.headers);
	if (gate) return gate;
	const body: unknown = await request.json().catch(() => null);
	if (typeof body !== "object" || body === null) {
		return Response.json({ error: "invalid JSON body" }, { status: 400 });
	}
	const { action, deviceId } = body as { action?: unknown; deviceId?: unknown };
	switch (action) {
		case "regenerate-pairing": {
			const pairingToken = regeneratePairingToken();
			return Response.json({ ok: true, pairingToken });
		}
		// The guest-session wave: mint/return the stable guest invite, or
		// kill it. The response carries the token so the caller can build
		// the pairing URL (same listener origin, ?key=<invite>).
		case "create-guest-invite": {
			const guestPairingToken = createGuestInvite();
			return Response.json({ ok: true, guestPairingToken });
		}
		case "revoke-guest-invite": {
			return Response.json({ ok: revokeGuestInvite() });
		}
		case "revoke": {
			if (typeof deviceId !== "string") {
				return Response.json({ error: "deviceId is required" }, { status: 400 });
			}
			return Response.json({ ok: revokeDevice(deviceId) });
		}
		case "apply": {
			return Response.json({ ok: true, listener: await applyRemoteAccessFromSettings() });
		}
		default:
			return Response.json(
				{
					error: "unknown action",
					supported: [
						"regenerate-pairing",
						"create-guest-invite",
						"revoke-guest-invite",
						"revoke",
						"apply",
					],
				},
				{ status: 400 },
			);
	}
}
