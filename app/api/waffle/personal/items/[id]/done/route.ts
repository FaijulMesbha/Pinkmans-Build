/**
 * POST /api/waffle/personal/items/:id/done — append one check-in.
 *
 * Body `{ at?, note? }`; `at` defaults to now (an ISO instant is validated in
 * the pinned zone). Returns `{ item, event }`. `Idempotency-Key` is required
 * so a phone retry never double-logs a check-in.
 */
import { markPersonalDone, WaffleValidationError } from "@/src/server";
import {
	deviceIdOf,
	failure,
	readNullableString,
	requireIdempotencyKey,
} from "../../../_shared.ts";

export const dynamic = "force-dynamic";

export async function POST(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		// A bodyless POST is valid (the check-in is "now" with no note), and
		// clients commonly send `content-type: application/json` with no body.
		const text = await req.text();
		let body: Record<string, unknown> = {};
		if (text.trim() !== "") {
			let parsed: unknown;
			try {
				parsed = JSON.parse(text);
			} catch {
				throw new WaffleValidationError("body must be a JSON object");
			}
			if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
				throw new WaffleValidationError("body must be a JSON object");
			}
			body = parsed as Record<string, unknown>;
		}
		const at = readNullableString(body, "at");
		const note = readNullableString(body, "note");
		const deviceId = deviceIdOf(req);
		const result = markPersonalDone(id, {
			...(typeof at === "string" ? { at } : {}),
			...(typeof note === "string" ? { note } : {}),
			idempotencyKey,
			...(deviceId === undefined ? {} : { deviceId }),
		});
		return Response.json(result);
	} catch (error) {
		return failure("POST /api/waffle/personal/items/[id]/done", error);
	}
}
