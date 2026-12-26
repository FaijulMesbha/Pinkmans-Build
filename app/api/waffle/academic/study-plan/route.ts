/**
 * POST /api/waffle/academic/study-plan — upload one study plan (multipart)
 *                                    and return the editable preview.
 * GET  /api/waffle/academic/study-plan?courseId= — one course's uploads.
 *
 * MULTIPART BY DESIGN: `courseId`, `file`, and an optional `title` (blank
 * defaults to the file name without its extension). The upload is a
 * `materials` row with `kind = 'study_plan'`; segment 23's parser turns it
 * into segments and the study-plan store extracts the preview from them.
 *
 * NOTHING IS CREATED HERE. The response is the plan plus its unconfirmed
 * preview rows; the owner edits and confirms them in their own request. That
 * is the whole L8 contract: preview first, confirm second.
 *
 * CAPS: 60 MB (413) and the material MIME allowlist (415), both owned by
 * segment 23's store — this route only applies the same guard before
 * buffering. `Idempotency-Key` is required and replays the first upload.
 */
import {
	MATERIAL_MAX_BYTES,
	MaterialSizeError,
	MaterialTypeError,
	createStudyPlan,
	listStudyPlans,
	resolveMaterialExtension,
} from "@/src/server";
import {
	badRequest,
	deviceIdOf,
	failure,
	queryString,
	requireIdempotencyKey,
} from "../_shared.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function formString(form: FormData, key: string): string | null {
	const value = form.get(key);
	return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** The title a browser file suggests: its name without the extension. */
function titleFromFilename(name: string): string {
	return name.replace(/\.[a-z0-9]{1,8}$/iu, "").trim() || name;
}

export async function POST(req: Request): Promise<Response> {
	try {
		const idempotencyKey = requireIdempotencyKey(req);

		// Cheap guard before buffering: a declared length already over the cap
		// plus multipart slack is refused without reading the body.
		const declared = Number(req.headers.get("content-length") ?? "");
		if (Number.isFinite(declared) && declared > MATERIAL_MAX_BYTES + 16 * 1024 * 1024) {
			throw new MaterialSizeError(declared);
		}

		let form: FormData;
		try {
			form = await req.formData();
		} catch {
			return badRequest("body must be multipart/form-data");
		}

		const file = form.get("file");
		if (!(file instanceof File)) return badRequest("file is required");
		if (file.size > MATERIAL_MAX_BYTES) throw new MaterialSizeError(file.size);

		const mime = file.type.trim().toLowerCase();
		if (resolveMaterialExtension(file.name, mime) === null) {
			throw new MaterialTypeError(mime === "" ? file.name : mime);
		}

		const courseId = formString(form, "courseId");
		if (courseId === null) return badRequest("courseId is required");
		const title = formString(form, "title") ?? titleFromFilename(file.name);
		const bytes = new Uint8Array(await file.arrayBuffer());
		const deviceId = deviceIdOf(req);

		const detail = await createStudyPlan(
			{
				courseId,
				title,
				filename: file.name,
				mime,
				bytes,
				totalBytes: file.size,
			},
			{ idempotencyKey, ...(deviceId === undefined ? {} : { deviceId }) },
		);
		return Response.json(detail, { status: 201 });
	} catch (error) {
		// The material store's two typed refusals: 413 over the cap, 415 on a
		// type the one parser cannot read.
		if (error instanceof MaterialSizeError || error instanceof MaterialTypeError) {
			return Response.json({ error: error.message }, { status: error.status });
		}
		return failure("POST /api/waffle/academic/study-plan", error);
	}
}

export async function GET(req: Request): Promise<Response> {
	try {
		const url = new URL(req.url);
		return Response.json(listStudyPlans(queryString(url, "courseId") ?? null));
	} catch (error) {
		return failure("GET /api/waffle/academic/study-plan", error);
	}
}
