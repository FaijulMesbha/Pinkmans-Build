/**
 * GET/POST /api/waffle/academic/lectures (segment 13, task 13.4; design §13).
 * A lecture is the bridge to the graph: a date, a topic and optional session,
 * source and entry references.
 */
import { createLecture, listLectures } from "@/src/server";
import {
	deviceIdOf,
	failure,
	jsonBody,
	lectureInputFrom,
	queryString,
	requireIdempotencyKey,
} from "../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
	try {
		const courseId = queryString(new URL(req.url), "courseId");
		return Response.json(listLectures(courseId === undefined ? {} : { courseId }));
	} catch (error) {
		return failure("GET /api/waffle/academic/lectures", error);
	}
}

export async function POST(req: Request): Promise<Response> {
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const input = { ...lectureInputFrom(body), idempotencyKey };
		const deviceId = deviceIdOf(req);
		if (deviceId !== undefined) input.deviceId = deviceId;
		return Response.json(createLecture(input));
	} catch (error) {
		return failure("POST /api/waffle/academic/lectures", error);
	}
}
