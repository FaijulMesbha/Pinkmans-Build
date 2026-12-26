/**
 * POST /api/waffle/entries — the capture front door (design §8.1, §13).
 * GET  /api/waffle/entries — the log, newest first, cursor-paginated.
 *
 * THIN BY LAW: parse the request, call ONE store function, return JSON.
 * All SQL, transactions and events live in src/server/waffle/entries.ts.
 *
 * The `Idempotency-Key` header is REQUIRED on POST (400 without): the
 * phone's outbox id is the key, and a retry after a dropped response must
 * return the first result instead of duplicating the capture. A device id
 * from the listener's `x-lh-device-id` header scopes the key; a key replayed
 * with a different payload is a 409 from the store.
 */
import {
	IdempotencyConflictError,
	WaffleNotFoundError,
	WaffleValidationError,
	createEntry,
	entryTaskLinks,
	listEntries,
	type CreateEntryInput,
} from "@/src/server";

export const dynamic = "force-dynamic";

const ENTRY_KINDS = new Set(["solution", "preference", "note", "win", "capture"]);

type Chip = NonNullable<CreateEntryInput["chip"]>;

function isChip(value: unknown): value is Chip {
	return typeof value === "string" && ENTRY_KINDS.has(value);
}

function badRequest(error: string): Response {
	return Response.json({ error }, { status: 400 });
}

/** Every failure the store can raise has a status; everything else is a
 *  bug and must not leak SQL text or internals to the client. */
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
	console.error("[waffle] POST/GET /api/waffle/entries failed:", error);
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

export async function POST(req: Request): Promise<Response> {
	const idempotencyKey = req.headers.get("idempotency-key")?.trim() ?? "";
	if (idempotencyKey === "") {
		return badRequest("Idempotency-Key header is required");
	}

	const body = await jsonBody(req);
	if (body === null) return badRequest("body must be a JSON object");

	const { text, chip, source } = body;
	if (typeof text !== "string" || text.trim() === "") {
		return badRequest("text must be a non-empty string");
	}
	if (chip !== undefined && chip !== null && !isChip(chip)) {
		return badRequest("chip must be one of solution, preference, note, win, capture");
	}
	if (source !== undefined && (typeof source !== "string" || source.trim() === "")) {
		return badRequest("source must be a non-empty string");
	}

	const deviceId = req.headers.get("x-lh-device-id")?.trim() || undefined;
	try {
		const result = createEntry({
			text,
			chip: chip === undefined ? null : (chip as Chip | null),
			...(typeof source === "string" ? { source } : {}),
			idempotencyKey,
			...(deviceId === undefined ? {} : { deviceId }),
		});
		return Response.json(result);
	} catch (error) {
		return failure(error);
	}
}

export async function GET(req: Request): Promise<Response> {
	const params = new URL(req.url).searchParams;

	const cursor = params.get("cursor") ?? undefined;

	const limitParam = params.get("limit");
	let limit: number | undefined;
	if (limitParam !== null) {
		limit = Number(limitParam);
		if (!Number.isInteger(limit) || limit < 1) return badRequest("limit must be a positive integer");
	}

	const kindParam = params.get("kind");
	if (kindParam !== null && !isChip(kindParam)) {
		return badRequest("kind must be one of solution, preference, note, win, capture");
	}

	const collectionId = params.get("collectionId") ?? undefined;
	// Lists include archived rows by default; `?includeArchived=0` is the
	// ONLY filter that hides them (design §8.1; GET [id] still returns them).
	const includeArchived = params.get("includeArchived") === "0" ? false : undefined;

	try {
		const page = listEntries({
			...(cursor === undefined ? {} : { cursor }),
			...(limit === undefined ? {} : { limit }),
			...(kindParam === null ? {} : { kind: kindParam as Chip }),
			...(collectionId === undefined ? {} : { collectionId }),
			...(includeArchived === undefined ? {} : { includeArchived }),
		});
		// Task 26.1: the Inbox badge needs the linked task, so the page carries
		// a compact link per entry — ONE query for the whole page's ids.
		const links = entryTaskLinks(page.entries.map((entry) => entry.id));
		return Response.json({
			...page,
			entries: page.entries.map((entry) => ({ ...entry, task: links.get(entry.id) ?? null })),
		});
	} catch (error) {
		return failure(error);
	}
}
