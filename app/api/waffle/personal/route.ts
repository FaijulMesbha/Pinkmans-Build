/**
 * GET /api/waffle/personal — the owner's personal items (migration 4).
 *
 * Bare array, active rows only unless `?includeArchived=1`. Thin by law:
 * one store call, JSON out.
 */
import { listPersonalItems } from "@/src/server";
import { failure, queryBool } from "./_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
	try {
		const includeArchived = queryBool(new URL(req.url), "includeArchived");
		return Response.json(
			listPersonalItems(includeArchived === undefined ? {} : { includeArchived }),
		);
	} catch (error) {
		return failure("GET /api/waffle/personal", error);
	}
}
