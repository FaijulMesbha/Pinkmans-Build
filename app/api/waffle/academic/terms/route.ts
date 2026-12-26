/**
 * GET/POST /api/waffle/academic/terms (segment 13, task 13.4; design §13).
 *
 * Thin by law: parse, compose ONE store call, return JSON. POST requires
 * `Idempotency-Key`; the device header scopes it (segment 09's plumbing).
 */
import { createTerm, listTerms } from "@/src/server";
import { deviceIdOf, failure, jsonBody, requireIdempotencyKey, termInputFrom } from "../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(_req: Request): Promise<Response> {
	try {
		return Response.json(listTerms());
	} catch (error) {
		return failure("GET /api/waffle/academic/terms", error);
	}
}

export async function POST(req: Request): Promise<Response> {
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const input = { ...termInputFrom(body), idempotencyKey };
		const deviceId = deviceIdOf(req);
		if (deviceId !== undefined) input.deviceId = deviceId;
		return Response.json(createTerm(input));
	} catch (error) {
		return failure("POST /api/waffle/academic/terms", error);
	}
}
