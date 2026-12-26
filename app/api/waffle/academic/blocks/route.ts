/**
 * GET/POST /api/waffle/academic/blocks (segment 13, task 13.4; design §13).
 * The timetable read: live courses only, weekday then start time.
 */
import { createBlock, listBlocks } from "@/src/server";
import {
	blockInputFrom,
	deviceIdOf,
	failure,
	jsonBody,
	queryString,
	requireIdempotencyKey,
} from "../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
	try {
		const courseId = queryString(new URL(req.url), "courseId");
		return Response.json(listBlocks(courseId === undefined ? {} : { courseId }));
	} catch (error) {
		return failure("GET /api/waffle/academic/blocks", error);
	}
}

export async function POST(req: Request): Promise<Response> {
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const input = { ...blockInputFrom(body), idempotencyKey };
		const deviceId = deviceIdOf(req);
		if (deviceId !== undefined) input.deviceId = deviceId;
		return Response.json(createBlock(input));
	} catch (error) {
		return failure("POST /api/waffle/academic/blocks", error);
	}
}
