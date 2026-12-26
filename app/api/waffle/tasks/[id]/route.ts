/**
 * GET/PATCH/DELETE /api/waffle/tasks/:id (design §13, §8.4).
 *
 * `GET` returns the task WITH its label ids and reminders. `PATCH` patches
 * the writable fields. `DELETE` is SOFT by default (archive, and its
 * subtasks with it); `?soft=0` is the hard delete. A missing id is 404 on
 * every method; the store owns the one-event-per-mutation rule.
 */
import { deleteTask, getTask, updateTask } from "@/src/server";
import { failure, jsonBody, taskPatchFrom } from "../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	const task = getTask(id);
	if (task === null) return Response.json({ error: "task not found" }, { status: 404 });
	return Response.json(task);
}

export async function PATCH(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const body = await jsonBody(req);
		return Response.json(updateTask(id, taskPatchFrom(body)));
	} catch (error) {
		return failure("PATCH /api/waffle/tasks/[id]", error);
	}
}

export async function DELETE(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	const hard = new URL(req.url).searchParams.get("soft") === "0";
	try {
		deleteTask(id, { hard });
		return Response.json({ ok: true, hard });
	} catch (error) {
		return failure("DELETE /api/waffle/tasks/[id]", error);
	}
}
