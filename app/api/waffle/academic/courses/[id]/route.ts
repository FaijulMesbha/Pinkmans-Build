/**
 * GET/PATCH/DELETE /api/waffle/academic/courses/:id (segment 13, task 13.4).
 * DELETE archives the course; a course that still owns assessments needs
 * `?cascade=1`, which archives their tasks (never deletes them).
 */
import { deleteCourse, getCourse, updateCourse } from "@/src/server";
import { coursePatchFrom, failure, jsonBody } from "../../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const course = getCourse(id);
		if (course === null) return Response.json({ error: "course not found" }, { status: 404 });
		return Response.json(course);
	} catch (error) {
		return failure("GET /api/waffle/academic/courses/[id]", error);
	}
}

export async function PATCH(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const body = await jsonBody(req);
		return Response.json(updateCourse(id, coursePatchFrom(body)));
	} catch (error) {
		return failure("PATCH /api/waffle/academic/courses/[id]", error);
	}
}

export async function DELETE(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	const cascade = new URL(req.url).searchParams.get("cascade") === "1";
	try {
		deleteCourse(id, { cascade });
		return Response.json({ ok: true, archived: true, cascade });
	} catch (error) {
		return failure("DELETE /api/waffle/academic/courses/[id]", error);
	}
}
