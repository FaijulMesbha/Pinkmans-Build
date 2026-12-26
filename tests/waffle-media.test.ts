/**
 * Segment 07 · task 07.1 — the media store.
 *
 * The brief pins the storage contract: bytes land under
 * `data/media/<yyyy>/<mm>/<id>.<ext>`, the extension comes from the mime
 * allowlist and never from the uploaded filename, the `media` row and the
 * file are written together (one transaction), deleting removes both (a
 * missing file is tolerated), and the owner must exist.
 *
 * Hermetic: LH_DATA_DIR is a temp directory set BEFORE the first import of
 * anything that binds paths (config.ts, the DB singleton).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-media-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { createEntry } = await import("../src/server/waffle/entries.ts");
const { createTask } = await import("../src/server/waffle/tasks.ts");
const { subscribe } = await import("../src/core/events.ts");
const {
	MEDIA_MAX_BYTES,
	MediaSizeError,
	MediaTypeError,
	addMedia,
	deleteMedia,
	listMedia,
	mediaFilePath,
} = await import("../src/server/waffle/media.ts");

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

function makeEntry(): string {
	return createEntry({ text: "a whiteboard worth keeping", idempotencyKey: "media-entry-key" }).entry.id;
}

function makeTask(): string {
	return createTask({ title: "read the whiteboard", idempotencyKey: "media-task-key" }).id;
}

function pngBytes(payload = "not-really-a-png"): Uint8Array {
	return new TextEncoder().encode(payload);
}

function mediaCount(): number {
	const row = waffleDb().prepare("SELECT COUNT(*) AS n FROM media").get() as { n: number };
	return row.n;
}

describe("addMedia", () => {
	it("writes the bytes under data/media/<yyyy>/<mm>/<id>.<ext> and returns the row", () => {
		const ownerId = makeEntry();
		const bytes = pngBytes("hello whiteboard");
		const row = addMedia("entry", ownerId, {
			bytes,
			mime: "image/png",
			filename: "whiteboard.png",
		});

		assert.match(row.id, /^[0-9A-Z]{20}$/);
		assert.equal(row.ownerType, "entry");
		assert.equal(row.ownerId, ownerId);
		assert.equal(row.kind, "image");
		assert.equal(row.mime, "image/png");
		assert.equal(row.bytes, bytes.byteLength);
		assert.equal(row.ocrState, "pending");
		assert.equal(row.durationMs, null);
		assert.equal(row.ocrText, null);
		assert.equal(row.transcript, null);

		const [year, month] = row.createdAt.slice(0, 7).split("-");
		const relative = path.join(year!, month!, `${row.id}.png`);
		assert.equal(row.path, relative, "the stored path is media-relative");

		const filePath = mediaFilePath(row.id);
		assert.equal(filePath, path.join(PATHS.waffleMedia, relative));
		assert.ok(fs.existsSync(filePath), "the file exists at mediaFilePath");
		assert.deepEqual(new Uint8Array(fs.readFileSync(filePath)), bytes);
		assert.equal(mediaCount(), 1);
	});

	it("derives the extension from the mime allowlist, never from the filename", () => {
		const ownerId = makeEntry();
		const png = addMedia("entry", ownerId, {
			bytes: pngBytes(),
			mime: "image/png",
			filename: "whiteboard.gif",
		});
		assert.ok(png.path.endsWith(`${png.id}.png`));

		const jpeg = addMedia("entry", ownerId, {
			bytes: pngBytes("jpeg"),
			mime: "image/jpeg",
			filename: "page.php",
		});
		assert.ok(jpeg.path.endsWith(`${jpeg.id}.jpg`));

		const wav = addMedia("entry", ownerId, {
			bytes: pngBytes("wav"),
			mime: "audio/wav",
			filename: "memo.wav",
		});
		assert.equal(wav.kind, "audio");
		assert.ok(wav.path.endsWith(`${wav.id}.wav`));

		const webm = addMedia("entry", ownerId, {
			bytes: pngBytes("webm"),
			mime: "audio/webm",
			filename: "memo.webm",
		});
		assert.ok(webm.path.endsWith(`${webm.id}.webm`));
	});

	it("rejects a mime outside the allowlist (415) and writes nothing", () => {
		const ownerId = makeEntry();
		for (const mime of ["image/gif", "application/pdf", "text/plain", ""]) {
			assert.throws(
				() => addMedia("entry", ownerId, { bytes: pngBytes(), mime, filename: "x.png" }),
				(error: unknown) => error instanceof MediaTypeError && error.status === 415,
				mime,
			);
		}
		assert.equal(mediaCount(), 0);
	});

	it("rejects bytes over 20 MB (413) and writes nothing", () => {
		const ownerId = makeEntry();
		const bytes = new Uint8Array(MEDIA_MAX_BYTES + 1);
		assert.throws(
			() => addMedia("entry", ownerId, { bytes, mime: "image/png", filename: "huge.png" }),
			(error: unknown) => error instanceof MediaSizeError && error.status === 413,
		);
		assert.equal(mediaCount(), 0);
	});

	it("validates the owner: an unknown entry or task is an error and writes nothing", () => {
		assert.throws(
			() => addMedia("entry", "NO-SUCH-ENTRY", { bytes: pngBytes(), mime: "image/png", filename: "x.png" }),
			(error: unknown) => (error as { status?: number }).status === 404,
		);
		assert.throws(
			() => addMedia("task", "NO-SUCH-TASK", { bytes: pngBytes(), mime: "image/png", filename: "x.png" }),
			(error: unknown) => (error as { status?: number }).status === 404,
		);
		assert.equal(mediaCount(), 0);
	});

	it("attaches to a task as well as an entry", () => {
		const taskId = makeTask();
		const row = addMedia("task", taskId, {
			bytes: pngBytes(),
			mime: "image/webp",
			filename: "page.webp",
		});
		assert.equal(row.ownerType, "task");
		assert.equal(row.ownerId, taskId);
		assert.equal(row.kind, "image");
	});

	it("writes one activity row and emits waffle-changed", () => {
		const ownerId = makeEntry();
		const events: string[] = [];
		const off = subscribe((event) => events.push(event.type));
		try {
			addMedia("entry", ownerId, { bytes: pngBytes(), mime: "image/png", filename: "x.png" });
		} finally {
			off();
		}
		const activity = waffleDb()
			.prepare("SELECT kind, entity_type, entity_id FROM activity WHERE entity_type = 'media'")
			.all() as unknown as { kind: string; entity_type: string; entity_id: string }[];
		assert.equal(activity.length, 1);
		assert.equal(activity[0]!.kind, "media.added");
		assert.deepEqual(events, ["waffle-changed"]);
	});
});

describe("listMedia", () => {
	it("returns only the requested owner's rows", () => {
		const entryA = makeEntry();
		const entryB = createEntry({ text: "second", idempotencyKey: "media-entry-key-2" }).entry.id;
		const first = addMedia("entry", entryA, { bytes: pngBytes("a"), mime: "image/png", filename: "a.png" });
		const second = addMedia("entry", entryA, { bytes: pngBytes("b"), mime: "image/jpeg", filename: "b.jpg" });
		addMedia("entry", entryB, { bytes: pngBytes("c"), mime: "image/png", filename: "c.png" });

		const rows = listMedia("entry", entryA);
		assert.deepEqual(rows.map((row) => row.id).sort(), [first.id, second.id].sort());
		assert.equal(listMedia("entry", entryB).length, 1);
		assert.deepEqual(listMedia("task", entryA), []);
	});
});

describe("deleteMedia", () => {
	it("removes the row and the file", () => {
		const ownerId = makeEntry();
		const row = addMedia("entry", ownerId, { bytes: pngBytes(), mime: "image/png", filename: "x.png" });
		const filePath = mediaFilePath(row.id);

		deleteMedia(row.id);

		assert.equal(mediaCount(), 0);
		assert.equal(fs.existsSync(filePath), false);
		assert.deepEqual(listMedia("entry", ownerId), []);
	});

	it("tolerates a file that is already gone", () => {
		const ownerId = makeEntry();
		const row = addMedia("entry", ownerId, { bytes: pngBytes(), mime: "image/png", filename: "x.png" });
		fs.rmSync(mediaFilePath(row.id), { force: true });

		assert.doesNotThrow(() => deleteMedia(row.id));
		assert.equal(mediaCount(), 0);
	});

	it("an unknown id is a 404", () => {
		assert.throws(
			() => deleteMedia("NO-SUCH-MEDIA"),
			(error: unknown) => (error as { status?: number }).status === 404,
		);
	});
});

describe("mediaFilePath", () => {
	it("is the absolute path of an existing attachment and 404s for an unknown id", () => {
		const ownerId = makeEntry();
		const row = addMedia("entry", ownerId, { bytes: pngBytes(), mime: "image/png", filename: "x.png" });
		assert.ok(path.isAbsolute(mediaFilePath(row.id)));
		assert.ok(fs.existsSync(mediaFilePath(row.id)));
		assert.throws(
			() => mediaFilePath("NO-SUCH-MEDIA"),
			(error: unknown) => (error as { status?: number }).status === 404,
		);
	});
});
