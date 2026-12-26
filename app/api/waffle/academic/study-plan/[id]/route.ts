/**
 * GET    /api/waffle/academic/study-plan/:id — the upload plus its editable
 *                                              preview rows.
 * PATCH  /api/waffle/academic/study-plan/:id — edit ONE preview row.
 * DELETE /api/waffle/academic/study-plan/:id — remove the upload.
 *
 * PATCH's body names the row: `{ itemId, title?, dueAt?, week?, weightPct?,
 * maxScore?, kind?, assessmentKind?, confidence? }`. The upload id stays in
 * the path (and DELETE owns that path), so one row is addressed without a
 * second nested route. A row that was already confirmed is frozen: the
 * created assessment/reading/task is the truth from then on.
 *
 * DELETE removes the upload, its segments and its unconfirmed preview; the
 * records created on confirm STAY (the plan is a source, not an owner).
 */
import type { PlanAssessmentKind, PlanConfidence, PlanItemKind } from "@/src/core";
import {
	WaffleValidationError,
	deleteStudyPlan,
	getStudyPlan,
	updateStudyPlanItem,
	type StudyPlanItemPatch,
} from "@/src/server";
import {
	deviceIdOf,
	failure,
	jsonBody,
	readNullableString,
	readNumberOrNull,
	readString,
	requiredString,
} from "../../_shared.ts";

export const dynamic = "force-dynamic";

function patchFrom(body: Record<string, unknown>): { itemId: string; patch: StudyPlanItemPatch } {
	const itemId = requiredString(body, "itemId");
	const patch: StudyPlanItemPatch = {};
	const title = readString(body, "title");
	if (title !== undefined) patch.title = title;
	const kind = readString(body, "kind");
	if (kind !== undefined) patch.kind = kind as PlanItemKind;
	const dueAt = readNullableString(body, "dueAt");
	if (dueAt !== undefined) patch.dueAt = dueAt;
	const week = readNumberOrNull(body, "week");
	if (week !== undefined) patch.week = week;
	const weightPct = readNumberOrNull(body, "weightPct");
	if (weightPct !== undefined) patch.weightPct = weightPct;
	const maxScore = readNumberOrNull(body, "maxScore");
	if (maxScore !== undefined) patch.maxScore = maxScore;
	const assessmentKind = readNullableString(body, "assessmentKind");
	if (assessmentKind !== undefined) patch.assessmentKind = assessmentKind as PlanAssessmentKind | null;
	const confidence = readString(body, "confidence");
	if (confidence !== undefined) patch.confidence = confidence as PlanConfidence;
	if (Object.keys(patch).length === 0) {
		throw new WaffleValidationError("no editable field supplied");
	}
	return { itemId, patch };
}

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const detail = getStudyPlan(id);
		if (detail === null) {
			return Response.json({ error: "study plan not found" }, { status: 404 });
		}
		return Response.json(detail);
	} catch (error) {
		return failure("GET /api/waffle/academic/study-plan/[id]", error);
	}
}

export async function PATCH(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const body = await jsonBody(req);
		const { itemId, patch } = patchFrom(body);
		const deviceId = deviceIdOf(req);
		const idempotencyKey = req.headers.get("idempotency-key")?.trim() ?? "";
		const updated = updateStudyPlanItem(id, itemId, patch, {
			...(idempotencyKey === "" ? {} : { idempotencyKey }),
			...(deviceId === undefined ? {} : { deviceId }),
		});
		return Response.json(updated);
	} catch (error) {
		return failure("PATCH /api/waffle/academic/study-plan/[id]", error);
	}
}

export async function DELETE(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		deleteStudyPlan(id);
		return Response.json({ ok: true, deleted: true });
	} catch (error) {
		return failure("DELETE /api/waffle/academic/study-plan/[id]", error);
	}
}
