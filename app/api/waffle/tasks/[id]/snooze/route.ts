/**
 * POST /api/waffle/tasks/:id/snooze (design §13, §8.2, §11.3).
 *
 * Body `{ minutes?: number, until?: ISO-8601 }`. Snoozes every enabled
 * reminder of the task: `snoozed_until` is set and the fire time re-armed
 * (the snooze instant wins over the schedule). `minutes` defaults to
 * `settings.waffle.snoozeDefaultMin`. A task with no reminder is a valid
 * request that snoozes nothing.
 */
import { snoozeTaskReminders } from "@/src/server";
import { badRequest, deviceIdOf, failure, jsonBody, requireIdempotencyKey } from "../../_shared.ts";

export const dynamic = "force-dynamic";

export async function POST(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const minutes = body.minutes;
		const until = body.until;
		if (minutes !== undefined && (typeof minutes !== "number" || !Number.isInteger(minutes))) {
			return badRequest("minutes must be an integer");
		}
		if (until !== undefined && typeof until !== "string") {
			return badRequest("until must be an ISO-8601 string");
		}
		const deviceId = deviceIdOf(req);
		const result = snoozeTaskReminders(id, {
			...(typeof minutes === "number" ? { minutes } : {}),
			...(typeof until === "string" ? { until } : {}),
			idempotencyKey,
			...(deviceId === undefined ? {} : { deviceId }),
		});
		return Response.json(result);
	} catch (error) {
		return failure("POST /api/waffle/tasks/[id]/snooze", error);
	}
}
