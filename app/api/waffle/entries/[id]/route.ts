/**
 * GET/PATCH/DELETE /api/waffle/entries/:id (design §8.1, §13).
 *
 * `GET` returns the entry whether or not it is archived (an archived row
 * carries `archivedAt`; only the list route can hide archived rows).
 * `PATCH` edits the four words a user can edit. `DELETE` is SOFT by
 * default (`archived_at`, and the linked task archives with it); `?soft=0`
 * is the hard delete the undo toast uses inside its 10-second window.
 *
 * Thin by law: parse, call one store function, return JSON.
 */
import {
	IdempotencyConflictError,
	WaffleNotFoundError,
	WaffleValidationError,
	deleteEntry,
	getEntry,
	updateEntry,
	type UpdateEntryPatch,
} from "@/src/server";

export const dynamic = "force-dynamic";

function badRequest(error: string): Response {
	return Response.json({ error }, { status: 400 });
}

function failure(error: unknown): Response {
	if (error instanceof WaffleValidationError) {
		return Response.json({ error: error.message }, { status: error.status });
	}
	if (error instanceof WaffleNotFoundError) {
		return Response.json({ error: error.message }, { status: error.status });
	}
	if (error instanceof IdempotencyConflictError) {
		return Response.json({ error: error.message }, { status: error.status });
	}
	console.error("[waffle] /api/waffle/entries/[id] failed:", error);
	return Response.json({ error: "internal error" }, { status: 500 });
}

async function jsonBody(req: Request): Promise<Record<string, unknown> | null> {
	try {
		const parsed: unknown = await req.json();
		return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	const entry = getEntry(id);
	if (entry === null) return Response.json({ error: "entry not found" }, { status: 404 });
	return Response.json(entry);
}

export async function PATCH(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	const body = await jsonBody(req);
	if (body === null) return badRequest("body must be a JSON object");

	const patch: UpdateEntryPatch = {};
	if ("title" in body) {
		if (typeof body.title !== "string") return badRequest("title must be a string");
		patch.title = body.title;
	}
	if ("body" in body) {
		if (typeof body.body !== "string") return badRequest("body must be a string");
		patch.body = body.body;
	}
	if ("why" in body) {
		if (body.why !== null && typeof body.why !== "string") {
			return badRequest("why must be a string or null");
		}
		patch.why = body.why as string | null;
	}
	if ("collectionId" in body) {
		if (body.collectionId !== null && typeof body.collectionId !== "string") {
			return badRequest("collectionId must be a string or null");
		}
		patch.collectionId = body.collectionId as string | null;
	}

	try {
		return Response.json(updateEntry(id, patch));
	} catch (error) {
		return failure(error);
	}
}

export async function DELETE(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	// `?soft=0` is the hard delete; anything else (including no parameter)
	// is the reversible archive.
	const hard = new URL(req.url).searchParams.get("soft") === "0";
	try {
		deleteEntry(id, { hard });
		return Response.json({ ok: true, hard });
	} catch (error) {
		return failure(error);
	}
}
