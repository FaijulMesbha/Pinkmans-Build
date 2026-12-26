/**
 * GET/PATCH/DELETE /api/waffle/academic/blocks/:id (segment 13, task 13.4).
 * Segment 12's mapping writes the created Google event id through PATCH.
 */
import { deleteBlock, getBlock, updateBlock } from "@/src/server";
import { blockPatchFrom, failure, jsonBody } from "../../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const block = getBlock(id);
		if (block === null) return Response.json({ error: "class block not found" }, { status: 404 });
		return Response.json(block);
	} catch (error) {
		return failure("GET /api/waffle/academic/blocks/[id]", error);
	}
}

export async function PATCH(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const body = await jsonBody(req);
		return Response.json(updateBlock(id, blockPatchFrom(body)));
	} catch (error) {
		return failure("PATCH /api/waffle/academic/blocks/[id]", error);
	}
}

export async function DELETE(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		deleteBlock(id);
		return Response.json({ ok: true });
	} catch (error) {
		return failure("DELETE /api/waffle/academic/blocks/[id]", error);
	}
}
