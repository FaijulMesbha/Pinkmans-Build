/**
 * GET/PATCH/DELETE /api/waffle/academic/lectures/:id (segment 13, task 13.4).
 * Deleting an entry nulls the lecture's reference (store reconciliation),
 * never the lecture.
 */
import { deleteLecture, getLecture, updateLecture } from "@/src/server";
import { failure, jsonBody, lecturePatchFrom } from "../../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const lecture = getLecture(id);
		if (lecture === null) return Response.json({ error: "lecture not found" }, { status: 404 });
		return Response.json(lecture);
	} catch (error) {
		return failure("GET /api/waffle/academic/lectures/[id]", error);
	}
}

export async function PATCH(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const body = await jsonBody(req);
		return Response.json(updateLecture(id, lecturePatchFrom(body)));
	} catch (error) {
		return failure("PATCH /api/waffle/academic/lectures/[id]", error);
	}
}

export async function DELETE(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		deleteLecture(id);
		return Response.json({ ok: true });
	} catch (error) {
		return failure("DELETE /api/waffle/academic/lectures/[id]", error);
	}
}
