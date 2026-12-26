/**
 * Segment 26 · task 26.7 — a rebuild keeps OCR and transcripts searchable.
 *
 * The live media re-index appends an attachment's OCR/transcript words to its
 * owner's `extra`; `rebuildSearchIndex()` dropped them, so a rebuild silently
 * lost photo and voice search. The rebuild now re-derives the same projection
 * for entries and tasks. These pins seed text that exists ONLY in `media`,
 * rebuild, and find it by keyword.
 *
 * Hermetic: LH_DATA_DIR is set before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-rebuild-media-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { createEntry } = await import("../src/server/waffle/entries.ts");
const { createTask } = await import("../src/server/waffle/tasks.ts");
const { rebuildSearchIndex, searchKeyword } = await import("../src/server/waffle/search-index.ts");

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
}

beforeEach(freshDb);

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

/** One attachment row with its extracted text (the segment-08 columns). */
function insertMedia(input: {
	id: string;
	ownerType: "entry" | "task";
	ownerId: string;
	kind: "image" | "audio";
	ocrText?: string;
	transcript?: string;
	createdAt: string;
}): void {
	waffleDb()
		.prepare(
			"INSERT INTO media (id, owner_type, owner_id, kind, path, mime, bytes, duration_ms, ocr_text, transcript, ocr_state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'done', ?)",
		)
		.run(
			input.id,
			input.ownerType,
			input.ownerId,
			input.kind,
			`${input.id}.bin`,
			input.kind === "image" ? "image/jpeg" : "audio/webm",
			10,
			input.ocrText ?? null,
			input.transcript ?? null,
			input.createdAt,
		);
}

function extraOf(ownerType: string, ownerId: string): string {
	const row = waffleDb()
		.prepare("SELECT extra FROM search_index WHERE owner_type = ? AND owner_id = ?")
		.get(ownerType, ownerId) as { extra: string | null } | undefined;
	return row?.extra ?? "";
}

function hits(term: string): string[] {
	return searchKeyword(term).map((hit) => `${hit.ownerType}:${hit.ownerId}`);
}

describe("rebuildSearchIndex keeps media text (26.7)", () => {
	it("finds an entry by a word that exists only in its photo's OCR", () => {
		const created = createEntry({
			text: "a photo of the seminar board",
			idempotencyKey: "rebuild-ocr-1",
		});
		insertMedia({
			id: "media-ocr",
			ownerType: "entry",
			ownerId: created.entry.id,
			kind: "image",
			ocrText: "fermionic condensate at 4 kelvin",
			createdAt: "2026-11-01T02:00:00.000Z",
		});
		assert.ok(!created.entry.title.includes("fermionic"), "the word is not in the entry text");

		rebuildSearchIndex();

		assert.ok(extraOf("entry", created.entry.id).includes("fermionic"));
		assert.ok(hits("fermionic").includes(`entry:${created.entry.id}`));
	});

	it("finds an entry by a word that exists only in its voice transcript", () => {
		const created = createEntry({
			text: "a voice note by the window",
			idempotencyKey: "rebuild-voice-1",
		});
		insertMedia({
			id: "media-voice",
			ownerType: "entry",
			ownerId: created.entry.id,
			kind: "audio",
			transcript: "superfluidity and the two-fluid model",
			createdAt: "2026-11-01T02:00:00.000Z",
		});

		rebuildSearchIndex();

		assert.ok(extraOf("entry", created.entry.id).includes("superfluidity"));
		assert.ok(hits("superfluidity").includes(`entry:${created.entry.id}`));
	});

	it("keeps a task attachment's text too (the live path's other branch)", () => {
		const task = createTask({ title: "Review the lab tape", idempotencyKey: "rebuild-task-1" });
		insertMedia({
			id: "media-task",
			ownerType: "task",
			ownerId: task.id,
			kind: "audio",
			transcript: "calibrate the spectrometer before noon",
			createdAt: "2026-11-01T02:00:00.000Z",
		});

		rebuildSearchIndex();

		assert.ok(extraOf("task", task.id).includes("spectrometer"));
		assert.ok(hits("spectrometer").includes(`task:${task.id}`));
	});

	it("still rebuilds the ordinary text (no regression)", () => {
		const created = createEntry({
			text: "a note about marmalade",
			idempotencyKey: "rebuild-plain-1",
		});
		rebuildSearchIndex();
		assert.ok(hits("marmalade").includes(`entry:${created.entry.id}`));
	});
});
