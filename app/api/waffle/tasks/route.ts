/**
 * POST /api/waffle/tasks — create a task (design §13).
 * GET  /api/waffle/tasks — list tasks, manually ordered, cursor-paginated.
 *
 * Thin by law: parse, call one store function, return JSON. `Idempotency-Key`
 * is required on POST; the device header scopes it.
 */
import { createTask, listTasks, type CreateTaskInput, type ListTasksQuery } from "@/src/server";
import {
	badRequest,
	deviceIdOf,
	failure,
	jsonBody,
	queryBool,
	queryInt,
	queryString,
	requireIdempotencyKey,
	taskPatchFrom,
} from "./_shared.ts";

export const dynamic = "force-dynamic";

const VIEWS = new Set(["today", "upcoming", "completed"]);

export async function POST(req: Request): Promise<Response> {
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const title = body.title;
		if (typeof title !== "string" || title.trim() === "") {
			return badRequest("title must be a non-empty string");
		}
		const parentId = body.parentId;
		if (parentId !== undefined && parentId !== null && typeof parentId !== "string") {
			return badRequest("parentId must be a string or null");
		}
		const input: CreateTaskInput = {
			...taskPatchFrom(body),
			title,
			...(typeof parentId === "string" ? { parentId } : {}),
			idempotencyKey,
		};
		const deviceId = deviceIdOf(req);
		if (deviceId !== undefined) input.deviceId = deviceId;
		return Response.json(createTask(input));
	} catch (error) {
		return failure("POST /api/waffle/tasks", error);
	}
}

export async function GET(req: Request): Promise<Response> {
	const url = new URL(req.url);
	try {
		const view = queryString(url, "view");
		if (view !== undefined && !VIEWS.has(view)) {
			return badRequest("view must be today, upcoming or completed");
		}
		const parentRaw = url.searchParams.get("parentId");
		const projectId = queryString(url, "projectId");
		const sectionId = queryString(url, "sectionId");
		const labelId = queryString(url, "labelId");
		const q = queryString(url, "q");
		const cursor = queryString(url, "cursor");
		const limit = queryInt(url, "limit");
		const completed = queryBool(url, "completed");
		const includeArchived = queryBool(url, "includeArchived");

		const query: ListTasksQuery = {
			...(projectId === undefined ? {} : { projectId }),
			...(sectionId === undefined ? {} : { sectionId }),
			...(parentRaw === null ? {} : { parentId: parentRaw === "" || parentRaw === "null" ? null : parentRaw }),
			...(labelId === undefined ? {} : { labelId }),
			...(view === undefined ? {} : { view: view as "today" | "upcoming" | "completed" }),
			...(completed === undefined ? {} : { completed }),
			...(includeArchived === undefined ? {} : { includeArchived }),
			...(q === undefined ? {} : { q }),
			...(cursor === undefined ? {} : { cursor }),
			...(limit === undefined ? {} : { limit }),
		};
		return Response.json(listTasks(query));
	} catch (error) {
		return failure("GET /api/waffle/tasks", error);
	}
}
