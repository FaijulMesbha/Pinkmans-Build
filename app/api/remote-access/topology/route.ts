/**
 * GET /api/remote-access/topology — the Devices map's read model.
 *
 * Unlike /api/remote-access (host-only: it carries the pairing token), this
 * route is safe for paired clients: it returns host identity, the device
 * ledger WITHOUT tokens, and a per-device online flag. That is what lets the
 * map render on the phone as well as on the host.
 *
 * Role is decided by the listener's own mark, never by a client header:
 *   - a request that arrived through the remote door carries x-lh-forwarded
 *     (the listener sets it, and the listener also sets x-lh-device-id after
 *     authenticating) → role "client";
 *   - a loopback/desktop request carries neither → role "host".
 *
 * Online means "spoke within DEVICE_ONLINE_WINDOW_MS" (live unflushed
 * presence OR the persisted lastSeen), so a device that closes its browser
 * turns grey within two minutes without any push.
 */
import * as os from "node:os";

import { effectiveSettings, remoteDeviceTopology, remoteListenerState } from "@/src/server";

export const dynamic = "force-dynamic";

const listenerOrder = { tailscale: 0, lan: 1, loopback: 2 } as const;

export function GET(request: Request) {
	const forwarded = request.headers.get("x-lh-forwarded") !== null;
	const thisDeviceId = request.headers.get("x-lh-device-id");
	const settings = effectiveSettings().remoteAccess;
	const listeners = [...remoteListenerState()].sort(
		(a, b) => listenerOrder[a.kind] - listenerOrder[b.kind] || a.address.localeCompare(b.address),
	);
	const listener = listeners[0] ?? null;
	return Response.json(
		{
			role: forwarded ? "client" : "host",
			thisDeviceId,
			host: {
				name: os.hostname(),
				platform: process.platform,
				remoteEnabled: settings.enabled,
				listener,
				listeners,
				uptimeSec: Math.round(process.uptime()),
				// Only the host knows the port it would use while disabled.
				port: listener?.port ?? settings.port,
			},
			...remoteDeviceTopology(),
			// Pairing is a host-only action (the token never leaves the host).
			canPair: !forwarded,
		},
		{ headers: { "cache-control": "no-store" } },
	);
}
