/**
 * GET/POST /api/waffle/academic/readings (segment 13, task 13.4; design §13).
 * `?courseId=`/`?status=` narrow the list; the order is due first.
 */
import { createReading, listReadings, type ListReadingsQuery } from "@/src/server";
import {
	deviceIdOf,
	failure,
	jsonBody,
	queryString,
	readingInputFrom,
	requireIdempotencyKey,
} from "../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
	try {
		const url = new URL(req.url);
		const courseId = queryString(url, "courseId");
		const status = queryString(url, "status");
		const query: ListReadingsQuery = {
			...(courseId === undefined ? {} : { courseId }),
			...(status === undefined ? {} : { status }),
		};
		return Response.json(listReadings(query));
	} catch (error) {
		return failure("GET /api/waffle/academic/readings", error);
	}
}

export async function POST(req: Request): Promise<Response> {
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const input = { ...readingInputFrom(body), idempotencyKey };
		const deviceId = deviceIdOf(req);
		if (deviceId !== undefined) input.deviceId = deviceId;
		return Response.json(createReading(input));
	} catch (error) {
		return failure("POST /api/waffle/academic/readings", error);
	}
}
