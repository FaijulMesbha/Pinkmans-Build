/**
 * POST /api/waffle/media — attach one file to an entry or a task.
 * GET  /api/waffle/media — list one owner's attachments (the drawer's read).
 *
 * MULTIPART BY DESIGN (brief 07.2): the body is `multipart/form-data` with
 * `ownerType` (`entry`|`task`), `ownerId`, and `file`. The route never
 * buffers through `text()`; `request.formData()` hands it a File and the
 * bytes come out once.
 *
 * THIN BY LAW: parse, call ONE store function, return JSON. The allowlist
 * (415), the 20 MB cap (413) and the owner check (404) live in
 * src/server/waffle/media.ts, so a direct store caller gets the same
 * refusals the wire does.
 *
 * IDEMPOTENT UPLOADS: when `Idempotency-Key` is present the whole attach
 * goes through `applyIdempotent`, so a retried upload returns the first
 * row and writes no second file (global constraint: every write route
 * accepts the header).
 *
 * The media GET list exists because the drawer refetches its attachments
 * after a restart (acceptance, segment 07); design §13 only lists the POST
 * and the byte-serving DELETE shape of this feature. It also carries the
 * cloud-wave `ml: {ocr, transcript}` capabilities (the enqueue gates), so a
 * strip whose row has no text can say WHY in the same read.
 */
import {
	IdempotencyConflictError,
	MediaSizeError,
	MediaTypeError,
	WaffleNotFoundError,
	WaffleValidationError,
	addMedia,
	applyIdempotent,
	cloudTranscriptionConfigured,
	listMedia,
	type MediaOwnerType,
	type MediaRow,
	visionOcrConfigured,
} from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OWNER_TYPES = new Set(["entry", "task"]);

function badRequest(error: string): Response {
	return Response.json({ error }, { status: 400 });
}

/** Every typed store error carries its status; anything else is a bug and
 *  must not leak SQL text or file paths to the client. */
function failure(error: unknown): Response {
	if (
		error instanceof MediaTypeError ||
		error instanceof MediaSizeError ||
		error instanceof WaffleValidationError ||
		error instanceof WaffleNotFoundError ||
		error instanceof IdempotencyConflictError
	) {
		return Response.json({ error: error.message }, { status: error.status });
	}
	console.error("[waffle] /api/waffle/media failed:", error);
	return Response.json({ error: "internal error" }, { status: 500 });
}

function isOwnerType(value: unknown): value is MediaOwnerType {
	return typeof value === "string" && OWNER_TYPES.has(value);
}

export async function POST(req: Request): Promise<Response> {
	let form: FormData;
	try {
		form = await req.formData();
	} catch {
		return badRequest("body must be multipart/form-data");
	}

	const ownerType = form.get("ownerType");
	const ownerId = form.get("ownerId");
	const file = form.get("file");

	if (!isOwnerType(ownerType)) return badRequest("ownerType must be entry or task");
	if (typeof ownerId !== "string" || ownerId.trim() === "") {
		return badRequest("ownerId must be a non-empty string");
	}
	if (!(file instanceof File)) return badRequest("file is required");

	const bytes = new Uint8Array(await file.arrayBuffer());
	const idempotencyKey = req.headers.get("idempotency-key")?.trim() ?? "";
	const deviceId = req.headers.get("x-lh-device-id")?.trim() || null;

	try {
		const attach = (): MediaRow =>
			addMedia(ownerType, ownerId, { bytes, mime: file.type, filename: file.name });
		const row = idempotencyKey === "" ? attach() : applyIdempotent(idempotencyKey, deviceId, attach);
		return Response.json(row);
	} catch (error) {
		return failure(error);
	}
}

export async function GET(req: Request): Promise<Response> {
	const params = new URL(req.url).searchParams;
	const ownerType = params.get("ownerType");
	const ownerId = params.get("ownerId");

	if (!isOwnerType(ownerType)) return badRequest("ownerType must be entry or task");
	if (ownerId === null || ownerId.trim() === "") {
		return badRequest("ownerId must be a non-empty string");
	}

	try {
		return Response.json({
			media: listMedia(ownerType, ownerId),
			ml: { ocr: visionOcrConfigured(), transcript: cloudTranscriptionConfigured() },
		});
	} catch (error) {
		return failure(error);
	}
}
