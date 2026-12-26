/**
 * GET/PATCH/DELETE /api/waffle/views/:id (design §13).
 *
 * PATCH also accepts `beforeId` — the sidebar's reorder gesture for a
 * pinned view (store-level `sort` rewrite, no separate route).
 */
import { deleteView, getView, updateView, type UpdateViewPatch } from "@/src/server";
import { badRequest, failure, jsonBody } from "../../tasks/_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	const view = getView(id);
	if (view === null) return Response.json({ error: "view not found" }, { status: 404 });
	return Response.json(view);
}

export async function PATCH(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const body = await jsonBody(req);
		const patch: UpdateViewPatch = {};
		if (Object.hasOwn(body, "name")) {
			if (typeof body.name !== "string") return badRequest("name must be a string");
			patch.name = body.name;
		}
		if (Object.hasOwn(body, "surface")) {
			if (body.surface !== "tasks" && body.surface !== "entries") {
				return badRequest('surface must be "tasks" or "entries"');
			}
			patch.surface = body.surface;
		}
		if (Object.hasOwn(body, "config")) {
			if (body.config === null || typeof body.config !== "object" || Array.isArray(body.config)) {
				return badRequest("config must be a JSON object");
			}
			patch.config = body.config as Record<string, unknown>;
		}
		if (Object.hasOwn(body, "pinned")) {
			if (typeof body.pinned !== "boolean") return badRequest("pinned must be a boolean");
			patch.pinned = body.pinned;
		}
		if (Object.hasOwn(body, "sort")) {
			if (typeof body.sort !== "string") return badRequest("sort must be a string");
			patch.sort = body.sort;
		}
		if (Object.hasOwn(body, "beforeId")) {
			if (body.beforeId !== null && typeof body.beforeId !== "string") {
				return badRequest("beforeId must be a string or null");
			}
			patch.beforeId = body.beforeId as string | null;
		}
		return Response.json(updateView(id, patch));
	} catch (error) {
		return failure("PATCH /api/waffle/views/[id]", error);
	}
}

export async function DELETE(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		deleteView(id);
		return Response.json({ ok: true });
	} catch (error) {
		return failure("DELETE /api/waffle/views/[id]", error);
	}
}
