/**
 * POST /api/waffle/tasks/bulk (design §13, §8.4 multi-select bar).
 *
 * Body `{ ids: string[], patch: { …task fields } }`. One transaction, one
 * activity row and one `waffle-changed` for the whole set — a 500-id
 * reschedule is one fact to every open client. Returns `{ applied }`.
 */
import { bulkApply } from "@/src/server";
import {
	badRequest,
	deviceIdOf,
	failure,
	jsonBody,
	requireIdempotencyKey,
	taskPatchFrom,
} from "../_shared.ts";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const ids = body.ids;
		if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== "string")) {
			return badRequest("ids must be a non-empty array of strings");
		}
		const patchBody = body.patch;
		if (patchBody === null || typeof patchBody !== "object" || Array.isArray(patchBody)) {
			return badRequest("patch must be a JSON object");
		}
		const deviceId = deviceIdOf(req);
		const applied = bulkApply(ids as string[], taskPatchFrom(patchBody as Record<string, unknown>), {
			idempotencyKey,
			...(deviceId === undefined ? {} : { deviceId }),
		});
		return Response.json({ applied });
	} catch (error) {
		return failure("POST /api/waffle/tasks/bulk", error);
	}
}
