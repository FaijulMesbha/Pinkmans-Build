/**
 * GET /api/waffle/schedule?from&to&device (design §13, brief 11.3).
 *
 * "What should the phone schedule next": every reminder fire in the window,
 * with a stable id (hash of task + occurrence + reminder), the copy the outbox
 * writes, and the two action buttons. Sorted by fire instant and capped at
 * 500. The response is a bare JSON array so the APK can map it straight onto
 * `LocalNotifications.schedule` entries.
 *
 * REMOTE DOOR: this route is a plain GET on the loopback Next server; the
 * remote listener authenticates the device and proxies it verbatim, adding
 * `x-lh-device-id`. `device` is the query form of the same identity — the
 * phone sends it when it pulls a schedule.
 */
import { scheduleOccurrences } from "@/src/server";
import { badRequest, failure, queryString } from "../tasks/_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
	const url = new URL(req.url);
	try {
		const from = queryString(url, "from");
		const to = queryString(url, "to");
		if (from === undefined) return badRequest("from is required");
		if (to === undefined) return badRequest("to is required");
		const device = queryString(url, "device") ?? null;
		return Response.json(scheduleOccurrences({ from, to, device }));
	} catch (error) {
		return failure("GET /api/waffle/schedule", error);
	}
}
