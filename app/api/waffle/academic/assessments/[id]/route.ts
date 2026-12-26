/**
 * GET/PATCH/DELETE /api/waffle/academic/assessments/:id (segment 13, task
 * 13.4). DELETE refuses a linked task unless `?cascade=1` confirms it.
 */
import { deleteAssessment, getAssessment, updateAssessment } from "@/src/server";
import { assessmentPatchFrom, failure, jsonBody } from "../../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const assessment = getAssessment(id);
		if (assessment === null) {
			return Response.json({ error: "assessment not found" }, { status: 404 });
		}
		return Response.json(assessment);
	} catch (error) {
		return failure("GET /api/waffle/academic/assessments/[id]", error);
	}
}

export async function PATCH(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const body = await jsonBody(req);
		return Response.json(updateAssessment(id, assessmentPatchFrom(body)));
	} catch (error) {
		return failure("PATCH /api/waffle/academic/assessments/[id]", error);
	}
}

export async function DELETE(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	const cascade = new URL(req.url).searchParams.get("cascade") === "1";
	try {
		deleteAssessment(id, { cascade });
		return Response.json({ ok: true, cascade });
	} catch (error) {
		return failure("DELETE /api/waffle/academic/assessments/[id]", error);
	}
}
