/**
 * GET/PATCH/DELETE /api/waffle/sections/:id (design §13).
 *
 * The brief's file list names the collection route; design §13 also lists
 * the per-id methods, and the board needs them (rename a column, remove it).
 * Deleting a section keeps its tasks — they lose the column, not the
 * project. One event per mutation, emitted by the store.
 */
import { deleteSection, getSection, updateSection } from "@/src/server";
import { badRequest, failure, jsonBody } from "../../tasks/_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	const section = getSection(id);
	if (section === null) return Response.json({ error: "section not found" }, { status: 404 });
	return Response.json(section);
}

export async function PATCH(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const body = await jsonBody(req);
		const patch: { name?: string; sort?: string } = {};
		if (Object.hasOwn(body, "name")) {
			if (typeof body.name !== "string") return badRequest("name must be a string");
			patch.name = body.name;
		}
		if (Object.hasOwn(body, "sort")) {
			if (typeof body.sort !== "string") return badRequest("sort must be a string");
			patch.sort = body.sort;
		}
		return Response.json(updateSection(id, patch));
	} catch (error) {
		return failure("PATCH /api/waffle/sections/[id]", error);
	}
}

export async function DELETE(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		deleteSection(id);
		return Response.json({ ok: true });
	} catch (error) {
		return failure("DELETE /api/waffle/sections/[id]", error);
	}
}
