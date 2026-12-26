/**
 * GET /api/health — one credential-free liveness line for the device map.
 *
 * The host and a second AppImage install are separate machines; without a
 * probe one cannot tell "the host is up" from "Tailscale is down". This route is deliberately narrow: host identity and
 * uptime only — never settings, keys, ledgers, or the pairing token. The
 * remote listener allowlists exactly this path (remote-access.ts step 2b),
 * so a tailnet peer may call it without a device token.
 *
 * `LH_APP_VERSION` is set by the desktop shell; a headless host may leave it
 * unset, in which case the field is null rather than invented.
 */
import * as os from "node:os";
import { publicUrl } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET() {
	return Response.json(
		{
			ok: true,
			name: os.hostname(),
			platform: process.platform,
			version: process.env.LH_APP_VERSION ?? null,
			uptimeSec: Math.round(process.uptime()),
			// The public tunnel origin (LH_PUBLIC_ORIGIN) while the public
			// loopback listener is running; null otherwise. Display only.
			publicUrl: publicUrl(),
		},
		{ headers: { "cache-control": "no-store" } },
	);
}
