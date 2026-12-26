/**
 * GET/POST /api/waffle/projects (design §13, §8.4 sidebar).
 *
 * POST requires `Idempotency-Key`. One level of nesting is the store's rule:
 * a child of a child is refused with the store's 400 message.
 */
import { createProject, listProjects, type CreateProjectInput } from "@/src/server";
import {
	badRequest,
	deviceIdOf,
	failure,
	jsonBody,
	queryBool,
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
		const parentId = body.parentId;
		if (parentId !== undefined && parentId !== null && typeof parentId !== "string") {
			return badRequest("parentId must be a string or null");
		}
		const kind = body.kind;
		if (kind !== undefined && kind !== "project" && kind !== "area") {
			return badRequest('kind must be "project" or "area"');
		}
		const color = body.color;
		if (color !== undefined && color !== null && typeof color !== "string") {
			return badRequest("color must be a hex string or null");
		}
		const sort = body.sort;
		if (sort !== undefined && typeof sort !== "string") {
			return badRequest("sort must be a string");
		}
		const deviceId = deviceIdOf(req);
		const input: CreateProjectInput = {
			name,
			...(typeof parentId === "string" ? { parentId } : {}),
			...(kind === undefined ? {} : { kind: kind as CreateProjectInput["kind"] }),
			...(color === undefined ? {} : { color: color as string | null }),
			...(typeof sort === "string" ? { sort } : {}),
			idempotencyKey,
			...(deviceId === undefined ? {} : { deviceId }),
		};
		return Response.json(createProject(input));
	} catch (error) {
		return failure("POST /api/waffle/projects", error);
	}
}

export async function GET(req: Request): Promise<Response> {
	const url = new URL(req.url);
	try {
		const parentRaw = url.searchParams.get("parentId");
		const includeArchived = queryBool(url, "includeArchived");
		return Response.json(
			listProjects({
				...(parentRaw === null
					? {}
					: { parentId: parentRaw === "" || parentRaw === "null" ? null : parentRaw }),
				...(includeArchived === undefined ? {} : { includeArchived }),
			}),
		);
	} catch (error) {
		return failure("GET /api/waffle/projects", error);
	}
}
