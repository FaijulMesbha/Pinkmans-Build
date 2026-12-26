/**
 * GET/POST /api/waffle/labels (design §13's `tags` path, brief 09.5's
 * `labels` name). POST requires `Idempotency-Key`; uniqueness is by
 * lowercase name, so `Work` twice is the store's 400.
 */
import { createLabel, listLabels } from "@/src/server";
import { badRequest, deviceIdOf, failure, jsonBody, requireIdempotencyKey } from "../tasks/_shared.ts";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const name = body.name;
		if (typeof name !== "string" || name.trim() === "") {
			return badRequest("name must be a non-empty string");
		}
		const color = body.color;
		if (color !== undefined && color !== null && typeof color !== "string") {
			return badRequest("color must be a hex string or null");
		}
		const deviceId = deviceIdOf(req);
		return Response.json(
			createLabel({
				name,
				...(color === undefined ? {} : { color: color as string | null }),
				idempotencyKey,
				...(deviceId === undefined ? {} : { deviceId }),
			}),
		);
	} catch (error) {
		return failure("POST /api/waffle/labels", error);
	}
}

export async function GET(): Promise<Response> {
	try {
		return Response.json(listLabels());
	} catch (error) {
		return failure("GET /api/waffle/labels", error);
	}
}
