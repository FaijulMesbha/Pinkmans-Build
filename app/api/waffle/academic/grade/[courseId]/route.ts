/**
 * GET /api/waffle/academic/grade/:courseId (segment 13, task 13.4; design
 * §13). Returns the computed `GradeResult` plus the per-assessment rows it
 * was made of — the UI renders the table and the card from one payload.
 */
import { courseGrade } from "@/src/server";
import { failure } from "../../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ courseId: string }> },
): Promise<Response> {
	const { courseId } = await params;
	try {
		return Response.json(courseGrade(courseId));
	} catch (error) {
		return failure("GET /api/waffle/academic/grade/[courseId]", error);
	}
}
