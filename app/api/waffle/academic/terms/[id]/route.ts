/**
 * GET/PATCH/DELETE /api/waffle/academic/terms/:id (segment 13, task 13.4).
 * DELETE detaches the term's courses only with `?cascade=1`.
 */
import { deleteTerm, getTerm, updateTerm } from "@/src/server";
import { failure, jsonBody, termPatchFrom } from "../../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const term = getTerm(id);
		if (term === null) return Response.json({ error: "term not found" }, { status: 404 });
		return Response.json(term);
	} catch (error) {
		return failure("GET /api/waffle/academic/terms/[id]", error);
	}
}

export async function PATCH(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const body = await jsonBody(req);
		return Response.json(updateTerm(id, termPatchFrom(body)));
	} catch (error) {
		return failure("PATCH /api/waffle/academic/terms/[id]", error);
	}
}

export async function DELETE(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	const cascade = new URL(req.url).searchParams.get("cascade") === "1";
	try {
		deleteTerm(id, { cascade });
		return Response.json({ ok: true, cascade });
	} catch (error) {
		return failure("DELETE /api/waffle/academic/terms/[id]", error);
	}
}
