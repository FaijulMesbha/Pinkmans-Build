/**
 * POST /api/waffle/materials — upload one course material (multipart).
 * GET  /api/waffle/materials?courseId= — one course's material shelf.
 *
 * MULTIPART BY DESIGN: the body is `multipart/form-data` with `courseId`,
 * `kind`, `title`, `language` (optional), and `file`. The route never
 * buffers through `text()`; `request.formData()` hands it one File.
 *
 * SEGMENT 23 / ADDENDUM L5: upload → deterministic parse → segments →
 * index. The parse runs automatically after a successful upload unless
 * `?parse=0` (the caller wants the bytes stored now and parsed later).
 * NEVER graph extraction — that is the whole point of L5.
 *
 * CAPS: 60 MB (413), MIME allowlist (415). Both live in the store too.
 * IDEMPOTENT: `Idempotency-Key` replays the first material and writes
 * nothing twice.
 */
import {
	MATERIAL_MAX_BYTES,
	MaterialSizeError,
	MaterialTypeError,
	createMaterial,
	listMaterials,
	parseMaterial,
	resolveMaterialExtension,
} from "@/src/server";
import type { Material } from "@/src/core";
import {
	badRequest,
	deviceIdOf,
	failure,
	queryString,
	requireIdempotencyKey,
} from "./_shared.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function formString(form: FormData, key: string): string | null {
	const value = form.get(key);
	return typeof value === "string" && value.trim() !== "" ? value : null;
}

export async function POST(req: Request): Promise<Response> {
	try {
		const url = new URL(req.url);
		const autoParse = url.searchParams.get("parse") !== "0";
		const idempotencyKey = requireIdempotencyKey(req);

		// Cheap guard before buffering the body: a declared length already
		// over the cap plus multipart slack is refused without reading it.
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

		// The allowlist is the MIME FIRST, the filename's extension second:
		// some browsers send an empty type for .md, and the store applies the
		// same rule, so the wire and a direct caller agree (415 otherwise).
		const mime = file.type.trim().toLowerCase();
		if (resolveMaterialExtension(file.name, mime) === null) {
			throw new MaterialTypeError(mime === "" ? file.name : mime);
		}

		const courseId = formString(form, "courseId");
		if (courseId === null) return badRequest("courseId is required");
		const kind = formString(form, "kind");
		if (kind === null) return badRequest("kind is required");
		const title = formString(form, "title");
		if (title === null) return badRequest("title is required");
		const language = formString(form, "language");

		const bytes = new Uint8Array(await file.arrayBuffer());
		const deviceId = deviceIdOf(req);
		const created = createMaterial(
			{
				courseId,
				kind,
				title,
				...(language === null ? {} : { language }),
				filename: file.name,
				mime,
				bytes,
				totalBytes: file.size,
			},
			{ idempotencyKey, ...(deviceId === undefined ? {} : { deviceId }) },
		);

		let material: Material = created;
		if (autoParse) {
			const parsed = await parseMaterial(created.id);
			material = parsed.material;
		}
		return Response.json(material, { status: 201 });
	} catch (error) {
		return failure("POST /api/waffle/materials", error);
	}
}

export async function GET(req: Request): Promise<Response> {
	try {
		const url = new URL(req.url);
		return Response.json(listMaterials(queryString(url, "courseId") ?? null));
	} catch (error) {
		return failure("GET /api/waffle/materials", error);
	}
}
