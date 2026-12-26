/**
 * GET/PATCH/DELETE /api/waffle/academic/readings/:id (segment 13, task 13.4).
 * The status toggle is a PATCH; the entry link is a reference, never a copy.
 */
import { deleteReading, getReading, updateReading } from "@/src/server";
import { failure, jsonBody, readingPatchFrom } from "../../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const reading = getReading(id);
		if (reading === null) return Response.json({ error: "reading not found" }, { status: 404 });
		return Response.json(reading);
	} catch (error) {
		return failure("GET /api/waffle/academic/readings/[id]", error);
	}
}

export async function PATCH(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const body = await jsonBody(req);
		return Response.json(updateReading(id, readingPatchFrom(body)));
	} catch (error) {
		return failure("PATCH /api/waffle/academic/readings/[id]", error);
	}
}

export async function DELETE(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		deleteReading(id);
		return Response.json({ ok: true });
	} catch (error) {
		return failure("DELETE /api/waffle/academic/readings/[id]", error);
	}
}
