/**
 * GET/POST /api/waffle/views (design §13, §8.4 saved views).
 *
 * POST requires `Idempotency-Key`. The config is opaque JSON here — the
 * pure view compiler (segment 10) validates it when it is applied; the store
 * only insists it is a JSON object. Pinned views keep a stable manual order.
 */
import { createView, listViews } from "@/src/server";
import {
	badRequest,
	deviceIdOf,
	failure,
	jsonBody,
	queryBool,
	queryString,
	requireIdempotencyKey,
} from "../tasks/_shared.ts";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const name = body.name;
		if (typeof name !== "string" || name.trim() === "") {
			return badRequest("name must be a non-empty string");
		}
		const surface = body.surface;
		if (surface !== "tasks" && surface !== "entries") {
			return badRequest('surface must be "tasks" or "entries"');
		}
		const config = body.config;
		if (config !== undefined && (config === null || typeof config !== "object" || Array.isArray(config))) {
			return badRequest("config must be a JSON object");
		}
		const pinned = body.pinned;
		if (pinned !== undefined && typeof pinned !== "boolean") {
			return badRequest("pinned must be a boolean");
		}
		const sort = body.sort;
		if (sort !== undefined && typeof sort !== "string") return badRequest("sort must be a string");
		const deviceId = deviceIdOf(req);
		return Response.json(
			createView({
				name,
				surface,
				...(config === undefined ? {} : { config: config as Record<string, unknown> }),
				...(typeof pinned === "boolean" ? { pinned } : {}),
				...(typeof sort === "string" ? { sort } : {}),
				idempotencyKey,
				...(deviceId === undefined ? {} : { deviceId }),
			}),
		);
	} catch (error) {
		return failure("POST /api/waffle/views", error);
	}
}

export async function GET(req: Request): Promise<Response> {
	const url = new URL(req.url);
	try {
		const surface = queryString(url, "surface");
		const pinned = queryBool(url, "pinned");
		return Response.json(
			listViews({
				...(surface === undefined ? {} : { surface }),
				...(pinned === undefined ? {} : { pinned }),
			}),
		);
	} catch (error) {
		return failure("GET /api/waffle/views", error);
	}
}
