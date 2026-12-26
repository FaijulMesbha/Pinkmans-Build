/**
 * POST /api/waffle/academic/study-plan/:id/confirm — turn the selected
 * preview rows into real records.
 *
 * Body: `{ itemIds: string[] }`. Each selected row becomes the entity its
 * `kind` names through segment 13/09's own stores (`assessment`, `reading`,
 * `task`), and its `created_entity_id` is stamped. A row that already has
 * that stamp is SKIPPED, so confirming twice creates nothing twice — the
 * failure mode the brief calls out. One `waffle-changed` closes the batch;
 * the creating stores also emit their own per-entity events.
 *
 * `Idempotency-Key` is required by the wave rule. The confirm's idempotency
 * is the `created_entity_id` skip itself (the brief's explicit contract):
 * a repeat with any key writes nothing twice and reports `created: 0`.
 */
import { WaffleValidationError, confirmStudyPlan } from "@/src/server";
import {
	deviceIdOf,
	failure,
	jsonBody,
	readStringArray,
	requireIdempotencyKey,
} from "../../../_shared.ts";

export const dynamic = "force-dynamic";

export async function POST(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const itemIds = readStringArray(body, "itemIds");
		if (itemIds === undefined) {
			throw new WaffleValidationError("itemIds is required");
		}
		const deviceId = deviceIdOf(req);
		const result = confirmStudyPlan(id, itemIds, {
			...(deviceId === undefined ? {} : { deviceId }),
		});
		return Response.json(result);
	} catch (error) {
		return failure("POST /api/waffle/academic/study-plan/[id]/confirm", error);
	}
}
