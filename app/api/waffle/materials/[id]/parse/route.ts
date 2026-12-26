/**
 * POST /api/waffle/materials/:id/parse — (re-)parse one material.
 *
 * The parse is the ONE deterministic parser (`parseSource`), never an LLM
 * extraction (addendum L5). It is naturally idempotent: the old segment and
 * index rows are replaced in one transaction, so a retry after a failure
 * cannot duplicate a page. A failed parse is a recorded state — the response
 * carries `status: "failed"` and `parseError`, and the upload stays usable
 * for another attempt.
 */
import { parseMaterial } from "@/src/server";
import { failure } from "../../_shared.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const { material } = await parseMaterial(id);
		return Response.json(material);
	} catch (error) {
		return failure("POST /api/waffle/materials/[id]/parse", error);
	}
}
