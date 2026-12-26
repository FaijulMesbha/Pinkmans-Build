/**
 * Segment 07 · task 07.2 — the upload/serve routes.
 *
 * The route handlers are driven directly (Request in, Response out) the way
 * the rest of the suite drives them, with LH_DATA_DIR set to a temp
 * directory BEFORE the first import. Real bytes are written and read back:
 * a multipart upload of a PNG, a 21 MB refusal, a GIF refusal, the
 * content-type/cache headers on GET, `?download=1`, the media list the
 * drawer refetches, and the restart acceptance — close the DB handle
 * (the next request reopens the same data dir) and the attachment is still
 * there, byte for byte.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-media-route-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { createEntry } = await import("../src/server/waffle/entries.ts");
const { MEDIA_MAX_BYTES } = await import("../src/server/waffle/media.ts");
const mediaRoute = await import("../app/api/waffle/media/route.ts");
const mediaIdRoute = await import("../app/api/waffle/media/[id]/route.ts");

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
	fs.rmSync(PATHS.waffleMedia, { recursive: true, force: true });
}

beforeEach(freshDb);

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

/** A tiny but real byte string (the store never decodes images). */
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

function makeEntry(): string {
	return createEntry({ text: "whiteboard of the week", idempotencyKey: "media-route-entry" }).entry.id;
}

interface UploadFields {
	ownerType?: string;
	ownerId?: string;
	bytes?: Uint8Array;
	mime?: string;
	filename?: string;
}

function uploadForm(fields: UploadFields = {}): FormData {
	const form = new FormData();
	form.set("ownerType", fields.ownerType ?? "entry");
	form.set("ownerId", fields.ownerId ?? "");
	form.set("file", new File([new Uint8Array(fields.bytes ?? PNG_BYTES)], fields.filename ?? "whiteboard.png", {
		type: fields.mime ?? "image/png",
	}));
	return form;
}

function uploadRequest(fields: UploadFields = {}, headers: Record<string, string> = {}): Request {
	return new Request("http://localhost/api/waffle/media", {
		method: "POST",
		headers,
		body: uploadForm(fields),
	});
}

function withId(id: string): { params: Promise<{ id: string }> } {
	return { params: Promise.resolve({ id }) };
}

function fileRequest(id: string, query = ""): Request {
	return new Request(`http://localhost/api/waffle/media/${id}${query}`);
}

function listRequest(query: string): Request {
	return new Request(`http://localhost/api/waffle/media${query}`);
}

function mediaCount(): number {
	const row = waffleDb().prepare("SELECT COUNT(*) AS n FROM media").get() as { n: number };
	return row.n;
}

function storedFiles(): string[] {
	if (!fs.existsSync(PATHS.waffleMedia)) return [];
	const files: string[] = [];
	const walk = (dir: string) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else files.push(full);
		}
	};
	walk(PATHS.waffleMedia);
	return files;
}

describe("POST /api/waffle/media", () => {
	it("attaches a multipart image to an entry and returns the media row", async () => {
		const ownerId = makeEntry();
		const response = await mediaRoute.POST(uploadRequest({ ownerId }));
		assert.equal(response.status, 200);
		const row = (await response.json()) as {
			id: string;
			ownerType: string;
			ownerId: string;
			kind: string;
			mime: string;
			bytes: number;
			path: string;
			ocrState: string;
		};
		assert.equal(row.ownerType, "entry");
		assert.equal(row.ownerId, ownerId);
		assert.equal(row.kind, "image");
		assert.equal(row.mime, "image/png");
		assert.equal(row.bytes, PNG_BYTES.byteLength);
		assert.equal(row.ocrState, "pending");
		assert.ok(row.path.endsWith(`${row.id}.png`));

		const filePath = path.join(PATHS.waffleMedia, row.path);
		assert.ok(fs.existsSync(filePath));
		assert.deepEqual(new Uint8Array(fs.readFileSync(filePath)), PNG_BYTES);
	});

	it("a .png is stored as png even when the filename lies (the mime decides)", async () => {
		const ownerId = makeEntry();
		const response = await mediaRoute.POST(
			uploadRequest({ ownerId, filename: "whiteboard.gif", mime: "image/png" }),
		);
		assert.equal(response.status, 200);
		const row = (await response.json()) as { id: string; path: string };
		assert.ok(row.path.endsWith(`${row.id}.png`));
	});

	it("rejects a .gif (415) and an unsupported owner type (400), writing nothing", async () => {
		const ownerId = makeEntry();
		const gif = await mediaRoute.POST(
			uploadRequest({ ownerId, filename: "animation.gif", mime: "image/gif" }),
		);
		assert.equal(gif.status, 415);
		assert.equal(mediaCount(), 0);
		assert.deepEqual(storedFiles(), []);

		const badOwner = await mediaRoute.POST(uploadRequest({ ownerType: "course", ownerId }));
		assert.equal(badOwner.status, 400);
		assert.equal(mediaCount(), 0);
	});

	it("rejects a 21 MB upload with 413 and writes nothing", async () => {
		const ownerId = makeEntry();
		const huge = new Uint8Array(MEDIA_MAX_BYTES + 1);
		const response = await mediaRoute.POST(uploadRequest({ ownerId, bytes: huge }));
		assert.equal(response.status, 413);
		assert.equal(mediaCount(), 0);
		assert.deepEqual(storedFiles(), []);
	});

	it("is idempotent under Idempotency-Key: the repeat returns the first row, one file", async () => {
		const ownerId = makeEntry();
		const headers = { "idempotency-key": "media-upload-1" };
		const first = await mediaRoute.POST(uploadRequest({ ownerId }, headers));
		const second = await mediaRoute.POST(uploadRequest({ ownerId }, headers));
		assert.equal(first.status, 200);
		assert.equal(second.status, 200);
		const a = (await first.json()) as { id: string };
		const b = (await second.json()) as { id: string };
		assert.equal(a.id, b.id);
		assert.equal(mediaCount(), 1);
		assert.equal(storedFiles().length, 1);

		const third = await mediaRoute.POST(
			uploadRequest({ ownerId }, { "idempotency-key": "media-upload-2" }),
		);
		assert.equal((await third.json() as { id: string }).id !== a.id, true);
		assert.equal(mediaCount(), 2);
	});
});

describe("GET /api/waffle/media/[id]", () => {
	it("streams the bytes with the stored content type and the immutable private cache header", async () => {
		const ownerId = makeEntry();
		const uploaded = (await (await mediaRoute.POST(uploadRequest({ ownerId }))).json()) as {
			id: string;
		};
		const response = await mediaIdRoute.GET(fileRequest(uploaded.id), withId(uploaded.id));
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("content-type"), "image/png");
		assert.equal(
			response.headers.get("cache-control"),
			"private, max-age=31536000, immutable",
		);
		assert.deepEqual(new Uint8Array(await response.arrayBuffer()), PNG_BYTES);
		assert.equal(response.headers.get("content-disposition"), null);
	});

	it("?download=1 adds an attachment Content-Disposition", async () => {
		const ownerId = makeEntry();
		const uploaded = (await (await mediaRoute.POST(uploadRequest({ ownerId }))).json()) as {
			id: string;
		};
		const response = await mediaIdRoute.GET(
			fileRequest(uploaded.id, "?download=1"),
			withId(uploaded.id),
		);
		assert.equal(response.status, 200);
		const disposition = response.headers.get("content-disposition") ?? "";
		assert.ok(disposition.startsWith("attachment;"), disposition);
		assert.ok(disposition.includes(`${uploaded.id}.png`), disposition);
	});

	it("an unknown id is 404", async () => {
		const response = await mediaIdRoute.GET(fileRequest("NO-SUCH-MEDIA"), withId("NO-SUCH-MEDIA"));
		assert.equal(response.status, 404);
	});
});

describe("GET /api/waffle/media (the drawer's list)", () => {
	it("returns only the owner's rows", async () => {
		const ownerA = makeEntry();
		const ownerB = createEntry({ text: "second", idempotencyKey: "media-route-entry-2" }).entry.id;
		const a = (await (await mediaRoute.POST(uploadRequest({ ownerId: ownerA }))).json()) as {
			id: string;
		};
		await mediaRoute.POST(uploadRequest({ ownerId: ownerB }));

		const response = await mediaRoute.GET(
			listRequest(`?ownerType=entry&ownerId=${encodeURIComponent(ownerA)}`),
		);
		assert.equal(response.status, 200);
		const body = (await response.json()) as {
			media: { id: string; ownerId: string }[];
			ml: { ocr: boolean; transcript: boolean };
		};
		assert.deepEqual(body.media.map((row) => row.id), [a.id]);
		assert.equal(body.media[0]!.ownerId, ownerA);
		// The cloud-wave gates ride the same read, so a text-less row can
		// say WHY. Booleans either way; OCR is off without a vision slot
		// (the transcript gate follows whichever Deepgram key this env has).
		assert.equal(typeof body.ml.transcript, "boolean");
		assert.equal(body.ml.ocr, false);
	});

	it("requires a valid ownerType and ownerId (400)", async () => {
		assert.equal((await mediaRoute.GET(listRequest(""))).status, 400);
		assert.equal((await mediaRoute.GET(listRequest("?ownerType=course&ownerId=x"))).status, 400);
		assert.equal((await mediaRoute.GET(listRequest("?ownerType=entry"))).status, 400);
	});
});

describe("DELETE /api/waffle/media/[id]", () => {
	it("removes the row and the file; a repeat is 404", async () => {
		const ownerId = makeEntry();
		const uploaded = (await (await mediaRoute.POST(uploadRequest({ ownerId }))).json()) as {
			id: string;
			path: string;
		};
		const filePath = path.join(PATHS.waffleMedia, uploaded.path);
		assert.ok(fs.existsSync(filePath));

		const deleted = await mediaIdRoute.DELETE(
			new Request(`http://localhost/api/waffle/media/${uploaded.id}`, { method: "DELETE" }),
			withId(uploaded.id),
		);
		assert.equal(deleted.status, 200);
		assert.equal(mediaCount(), 0);
		assert.equal(fs.existsSync(filePath), false);

		const again = await mediaIdRoute.DELETE(
			new Request(`http://localhost/api/waffle/media/${uploaded.id}`, { method: "DELETE" }),
			withId(uploaded.id),
		);
		assert.equal(again.status, 404);
	});
});

describe("acceptance — a photo attached to an entry survives a restart", () => {
	it("still lists and serves the bytes after the DB handle is closed", async () => {
		const ownerId = makeEntry();
		const uploaded = (await (await mediaRoute.POST(uploadRequest({ ownerId }))).json()) as {
			id: string;
		};

		// The "restart": drop the process-wide handle; the next open re-reads
		// the same data directory (the server process restarts, the host does
		// not move).
		resetWaffleDbForTest();

		const list = await mediaRoute.GET(
			listRequest(`?ownerType=entry&ownerId=${encodeURIComponent(ownerId)}`),
		);
		assert.equal(list.status, 200);
		const rows = ((await list.json()) as { media: { id: string; ownerId: string }[] }).media;
		assert.equal(rows.length, 1);
		assert.equal(rows[0]!.id, uploaded.id);

		const served = await mediaIdRoute.GET(fileRequest(uploaded.id), withId(uploaded.id));
		assert.equal(served.status, 200);
		assert.deepEqual(new Uint8Array(await served.arrayBuffer()), PNG_BYTES);
	});
});
