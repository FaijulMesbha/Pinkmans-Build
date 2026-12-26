/**
 * GET /api/waffle/notifications?since (design §13, brief 11.3).
 *
 * The phone's catch-up pull: its undelivered notification rows, ordered by
 * `fire_at, id`, acked rows excluded. `since` is an ISO-8601 instant and is
 * idempotent — the same cursor returns the same rows. The device comes from
 * the remote listener's `x-lh-device-id` header (or `?device` for the local
 * browser) so one phone never sees another's addressed rows.
 *
 * REMOTE DOOR: a plain GET; the listener authenticates and proxies it.
 */
import { pullNotifications } from "@/src/server";
import { deviceIdOf, failure, queryString } from "../tasks/_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
	const url = new URL(req.url);
	try {
		const deviceId = deviceIdOf(req) ?? queryString(url, "device") ?? null;
		const since = queryString(url, "since") ?? null;
		return Response.json(pullNotifications(deviceId, since));
	} catch (error) {
		return failure("GET /api/waffle/notifications", error);
	}
}
