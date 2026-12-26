/**
 * GET/POST /api/waffle/academic/assessments (segment 13, task 13.4; design
 * §13). Creating one with a due date creates its linked task in the same
 * write — the link lives in the store, never here.
 */
import { createAssessment, listAssessments, type ListAssessmentsQuery } from "@/src/server";
import {
	assessmentInputFrom,
	deviceIdOf,
	failure,
	jsonBody,
	queryString,
	requireIdempotencyKey,
} from "../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
	try {
		const url = new URL(req.url);
		const courseId = queryString(url, "courseId");
		const status = queryString(url, "status");
		const query: ListAssessmentsQuery = {
			...(courseId === undefined ? {} : { courseId }),
			...(status === undefined ? {} : { status }),
		};
		return Response.json(listAssessments(query));
	} catch (error) {
		return failure("GET /api/waffle/academic/assessments", error);
	}
}

export async function POST(req: Request): Promise<Response> {
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const input = { ...assessmentInputFrom(body), idempotencyKey };
		const deviceId = deviceIdOf(req);
		if (deviceId !== undefined) input.deviceId = deviceId;
		return Response.json(createAssessment(input));
	} catch (error) {
		return failure("POST /api/waffle/academic/assessments", error);
	}
}
