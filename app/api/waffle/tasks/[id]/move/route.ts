/**
 * POST /api/waffle/tasks/:id/move (design §13, §8.4 board drag).
 *
 * Body `{ projectId?, sectionId?, beforeId? }`. `beforeId: null` (or an
 * absent field) moves the task to the END of the target list; a string
 * places it immediately before that sibling. The store rewrites `order_key`
 * between the right neighbours and keeps the subtasks with the parent.
 */
import { moveTask, type MoveTaskTarget } from "@/src/server";
import { failure, jsonBody, requireIdempotencyKey } from "../../_shared.ts";

export const dynamic = "force-dynamic";

export async function POST(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const target: MoveTaskTarget = {};
		for (const key of ["projectId", "sectionId", "beforeId"] as const) {
			if (!Object.hasOwn(body, key)) continue;
			const value = body[key];
			if (value !== null && typeof value !== "string") {
				return Response.json({ error: `${key} must be a string or null` }, { status: 400 });
			}
			target[key] = value as string | null;
		}
		return Response.json(moveTask(id, target, { idempotencyKey }));
	} catch (error) {
		return failure("POST /api/waffle/tasks/[id]/move", error);
	}
}
