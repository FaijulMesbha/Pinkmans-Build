/**
 * GET    /api/waffle/media/:id — stream one attachment's bytes.
 * DELETE /api/waffle/media/:id — remove the row and the file (the strip's
 *                                remove button).
 *
 * THE SERVING CONTRACT (brief 07.2): the stored content type, and
 * `Cache-Control: private, max-age=31536000, immutable` — the id never
 * changes, so a browser may keep the bytes for a year, but only in the
 * user's own cache (`private`: attachments are the user's memory bank, not
 * a CDN asset). `?download=1` adds `Content-Disposition: attachment`.
 *
 * SECURITY: the path comes from the row (`mediaFilePath(id)`), never from
 * the URL, so `..%2F..%2Fetc%2Fpasswd` is just an id that does not exist.
 * The content type is whatever the allowlist accepted at upload time.
 */
import fs from "node:fs";
import path from "node:path";
import {
	IdempotencyConflictError,
	WaffleNotFoundError,
	WaffleValidationError,
	deleteMedia,
	getMedia,
	mediaFilePath,
} from "@/src/server";
import type { MediaRow } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function failure(error: unknown): Response {
	if (error instanceof WaffleNotFoundError || error instanceof WaffleValidationError) {
		return Response.json({ error: error.message }, { status: error.status });
	}
	if (error instanceof IdempotencyConflictError) {
		return Response.json({ error: error.message }, { status: error.status });
	}
	console.error("[waffle] /api/waffle/media/[id] failed:", error);
	return Response.json({ error: "internal error" }, { status: 500 });
}

export async function GET(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	const row: MediaRow | null = getMedia(id);
	if (row === null) return Response.json({ error: "media not found" }, { status: 404 });

	let bytes: Buffer;
	try {
		bytes = fs.readFileSync(mediaFilePath(id));
	} catch {
		// The row survived but its bytes did not (a hand-edited media dir).
		// 404 is the honest answer; the drawer can then offer a remove.
		return Response.json({ error: "media file is missing" }, { status: 404 });
	}

	const headers: Record<string, string> = {
		"Content-Type": row.mime ?? "application/octet-stream",
		"Content-Length": String(bytes.byteLength),
		"Cache-Control": "private, max-age=31536000, immutable",
	};
	if (new URL(req.url).searchParams.get("download") === "1") {
		headers["Content-Disposition"] = `attachment; filename="${path.basename(mediaFilePath(id))}"`;
	}

	// A fresh ArrayBuffer body: `Response` accepts a BufferSource, and this
	// keeps the stored bytes exactly as they are (no text round-trip).
	const body = new Uint8Array(bytes.byteLength);
	body.set(bytes);

	return new Response(body.buffer, { headers });
}

export async function DELETE(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		deleteMedia(id);
		return Response.json({ ok: true });
	} catch (error) {
		return failure(error);
	}
}
