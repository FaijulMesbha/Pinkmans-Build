/**
 * POST /api/waffle/tasks/:id/complete (design §13, §8.2).
 *
 * Body `{ completed?: boolean }` — absent means complete. `false` is the
 * drawer's Un-complete toggle (clear `completed_at`, restore the previous
 * occurrence from the completion row, re-arm the reminders). The recurrence
 * advance is the store's job, never the route's; `Idempotency-Key` makes a
 * client retry safe, and the store also refuses to advance twice inside one
 * wall-clock second.
 */
import { completeTask } from "@/src/server";
import { badRequest, deviceIdOf, failure, jsonBody, requireIdempotencyKey } from "../../_shared.ts";

export const dynamic = "force-dynamic";

export async function POST(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const hasBody = req.headers.get("content-length") !== "0" && req.headers.get("content-type") !== null;
		const body = hasBody ? await jsonBody(req) : {};
		const completed = body.completed;
		if (completed !== undefined && typeof completed !== "boolean") {
			return badRequest("completed must be a boolean");
		}
		const deviceId = deviceIdOf(req);
		const result = completeTask(id, {
			...(typeof completed === "boolean" ? { completed } : {}),
			idempotencyKey,
			...(deviceId === undefined ? {} : { deviceId }),
		});
		return Response.json(result);
	} catch (error) {
		return failure("POST /api/waffle/tasks/[id]/complete", error);
	}
}
