/**
 * GET/PATCH/DELETE /api/waffle/projects/:id (design §13).
 *
 * DELETE archives the project. With live tasks it is refused (400) unless
 * `?cascade=1`, which archives those tasks instead — never hard-deletes
 * them. One event per mutation, emitted by the store.
 */
import { deleteProject, getProject, updateProject, type UpdateProjectPatch } from "@/src/server";
import { badRequest, failure, jsonBody } from "../../tasks/_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	const project = getProject(id);
	if (project === null) return Response.json({ error: "project not found" }, { status: 404 });
	return Response.json(project);
}

export async function PATCH(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const body = await jsonBody(req);
		const patch: UpdateProjectPatch = {};
		if (Object.hasOwn(body, "name")) {
			if (typeof body.name !== "string") return badRequest("name must be a string");
			patch.name = body.name;
		}
		if (Object.hasOwn(body, "color")) {
			if (body.color !== null && typeof body.color !== "string") {
				return badRequest("color must be a hex string or null");
			}
			patch.color = body.color as string | null;
		}
		if (Object.hasOwn(body, "kind")) {
			if (body.kind !== "project" && body.kind !== "area") {
				return badRequest('kind must be "project" or "area"');
			}
			patch.kind = body.kind;
		}
		if (Object.hasOwn(body, "sort")) {
			if (typeof body.sort !== "string") return badRequest("sort must be a string");
			patch.sort = body.sort;
		}
		return Response.json(updateProject(id, patch));
	} catch (error) {
		return failure("PATCH /api/waffle/projects/[id]", error);
	}
}

export async function DELETE(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	const cascade = new URL(req.url).searchParams.get("cascade");
	const cascadeFlag = cascade === "1" || cascade === "true";
	try {
		deleteProject(id, { cascade: cascadeFlag });
		return Response.json({ ok: true, cascade: cascadeFlag });
	} catch (error) {
		return failure("DELETE /api/waffle/projects/[id]", error);
	}
}
