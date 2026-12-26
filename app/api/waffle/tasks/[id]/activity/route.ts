/**
 * GET /api/waffle/tasks/:id/activity (segment 26.4).
 *
 * The task drawer's read-only history: the store's `activity` rows for the
 * task, newest first and capped. Thin by law — one store read, no SQL here,
 * no write and no event. An unknown id is the store's 404.
 */
import { listTaskActivity } from "@/src/server";
import { failure } from "../../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	try {
		const { id } = await params;
		return Response.json(listTaskActivity(id));
	} catch (error) {
		return failure("GET /api/waffle/tasks/[id]/activity", error);
	}
}
