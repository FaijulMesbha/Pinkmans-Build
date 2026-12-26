/**
 * GET    /api/waffle/materials/:id — the material plus its parsed segments
 *                                    (the read-only viewer, task 23.6).
 * DELETE /api/waffle/materials/:id — rows, segments, index rows and the
 *                                    directory (acceptance: gone from search
 *                                    and disk).
 *
 * The detail response is `{ ...material, segments }`. Segments are already
 * rows in the DB; returning them in `ord` order is the viewer's one read —
 * no PDF viewer, no re-parse, and the page label carries the OCR flag when
 * the parser flagged that page.
 */
import { deleteMaterial, getMaterial, listMaterialSegments } from "@/src/server";
import { failure } from "../_shared.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const material = getMaterial(id);
		if (material === null) {
			return Response.json({ error: "material not found" }, { status: 404 });
		}
		return Response.json({ ...material, segments: listMaterialSegments(id) });
	} catch (error) {
		return failure("GET /api/waffle/materials/[id]", error);
	}
}

export async function DELETE(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		deleteMaterial(id);
		return Response.json({ ok: true, deleted: true });
	} catch (error) {
		return failure("DELETE /api/waffle/materials/[id]", error);
	}
}
