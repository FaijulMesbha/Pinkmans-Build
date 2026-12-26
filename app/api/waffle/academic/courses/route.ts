/**
 * GET/POST /api/waffle/academic/courses (segment 13, task 13.4; design §13).
 * `?termId=` narrows the list; `?includeArchived=1` includes archived rows.
 */
import { createCourse, listCourses, type ListCoursesQuery } from "@/src/server";
import {
	deviceIdOf,
	failure,
	jsonBody,
	queryBool,
	queryString,
	requireIdempotencyKey,
	courseInputFrom,
} from "../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
	try {
		const url = new URL(req.url);
		const termId = queryString(url, "termId");
		const includeArchived = queryBool(url, "includeArchived");
		const query: ListCoursesQuery = {
			...(termId === undefined ? {} : { termId }),
			...(includeArchived === undefined ? {} : { includeArchived }),
		};
		return Response.json(listCourses(query));
	} catch (error) {
		return failure("GET /api/waffle/academic/courses", error);
	}
}

export async function POST(req: Request): Promise<Response> {
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const input = { ...courseInputFrom(body), idempotencyKey };
		const deviceId = deviceIdOf(req);
		if (deviceId !== undefined) input.deviceId = deviceId;
		return Response.json(createCourse(input));
	} catch (error) {
		return failure("POST /api/waffle/academic/courses", error);
	}
}
