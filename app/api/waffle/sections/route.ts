/**
 * GET/POST /api/waffle/sections (design §13 board columns).
 *
 * POST requires `Idempotency-Key`; the section belongs to one existing
 * project (the store answers 404 for a missing project).
 */
import { createSection, listSections } from "@/src/server";
import {
	badRequest,
	deviceIdOf,
	failure,
	jsonBody,
	queryString,
	requireIdempotencyKey,
} from "../tasks/_shared.ts";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const projectId = body.projectId;
		const name = body.name;
		if (typeof projectId !== "string" || projectId === "") {
			return badRequest("projectId must be a non-empty string");
		}
		if (typeof name !== "string" || name.trim() === "") {
			return badRequest("name must be a non-empty string");
		}
		const sort = body.sort;
		if (sort !== undefined && typeof sort !== "string") return badRequest("sort must be a string");
		const deviceId = deviceIdOf(req);
		return Response.json(
			createSection({
				projectId,
				name,
				...(typeof sort === "string" ? { sort } : {}),
				idempotencyKey,
				...(deviceId === undefined ? {} : { deviceId }),
			}),
		);
	} catch (error) {
		return failure("POST /api/waffle/sections", error);
	}
}

export async function GET(req: Request): Promise<Response> {
	try {
		return Response.json(listSections(queryString(new URL(req.url), "projectId")));
	} catch (error) {
		return failure("GET /api/waffle/sections", error);
	}
}
