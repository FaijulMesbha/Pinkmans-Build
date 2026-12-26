/**
 * DELETE /api/waffle/personal/events/:id — undo one check-in.
 *
 * Deletes the event, restores `lastDoneAt` to the previous event (or null),
 * re-arms the reminder and returns the updated item. A missing event is 404.
 */
import { deletePersonalEvent } from "@/src/server";
import { failure } from "../../_shared.ts";

export const dynamic = "force-dynamic";

export async function DELETE(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		return Response.json(deletePersonalEvent(id));
	} catch (error) {
		return failure("DELETE /api/waffle/personal/events/[id]", error);
	}
}
