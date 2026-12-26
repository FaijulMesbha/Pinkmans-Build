/**
 * MEDIA — the attachment store (segment 07, design §7.4, plan 07.1).
 *
 * One module owns every SQL statement over `media` and the bytes those rows
 * point at. Routes compose these functions and never contain SQL; the
 * browser never names a path.
 *
 * STORAGE LAYOUT (design §7.4): `data/media/<yyyy>/<mm>/<id>.<ext>`. The
 * extension is derived from the MIME ALLOWLIST — never from the uploaded
 * filename, which is caller-controlled text and would smuggle `.html`/`.php`
 * past a static server. The stored `path` column is RELATIVE to
 * `PATHS.waffleMedia` (`2026/11/<id>.png`): the database stays portable
 * across an `LH_DATA_DIR` move and a restored backup, and every reader goes
 * through `mediaFilePath(id)` so there is exactly one way to turn a row id
 * into a path (path traversal is impossible by construction: the id comes
 * from the row, never from the request).
 *
 * THE WRITE IS ATOMIC (brief 07.1): the file and the row are written inside
 * one transaction. A failed write leaves no row; a failed row insert removes
 * the bytes it had just written. The savepoint helper nests safely inside
 * the route's idempotency transaction, so a replay writes neither bytes nor
 * a row.
 *
 * OCR IS NOT THIS SEGMENT (design §8.3): `ocr_state` is inserted as
 * `pending`; segment 08 fills `ocr_text`/`transcript` and flips the state.
 * `MediaRow` mirrors the `media` table one-to-one (camelCase) reusing the
 * core `EntryMedia` shape so the drawer and the ML worker speak one type.
 *
 * Every mutation writes an `activity` row and emits `waffle-changed`
 * (design §7's notify-then-fetch contract).
 */

import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import { emit } from "../../core/events.ts";
import { newId } from "../../core/waffle/ids.ts";
import type { EntryMedia, MediaKind, OwnerType } from "../../core/waffle/types.ts";
import { writeActivity } from "./activity.ts";
import { waffleDb } from "./db.ts";
import { WaffleNotFoundError, WaffleValidationError } from "./entries.ts";
import { enqueueMlJob } from "./ml/queue.ts";
import { cloudTranscriptionConfigured, visionOcrConfigured } from "./ml/cloud-media.ts";
import { indexRow } from "./search-index.ts";

/** The one row shape for an attachment. `EntryMedia` is the core contract
 *  (src/core/waffle/types.ts); this alias carries the plan's `MediaRow`
 *  name without a second shape. */
export type MediaRow = EntryMedia;

/** Attachments belong to a log entry or a task (design §7.2's comment). */
export type MediaOwnerType = "entry" | "task";

/** The MIME allowlist (brief 07.1). Anything else is a 415 at the route. */
export const MEDIA_MIME_EXTENSIONS: Readonly<Record<string, string>> = Object.freeze({
	"image/jpeg": "jpg",
	"image/png": "png",
	"image/webp": "webp",
	"audio/wav": "wav",
	"audio/webm": "webm",
});

/** 20 MB (brief 07.1) — enforced here, not only in the route. */
export const MEDIA_MAX_BYTES = 20 * 1024 * 1024;

/** A mime outside the allowlist — the route maps this to 415. */
export class MediaTypeError extends Error {
	readonly status = 415;

	constructor(mime: string) {
		super(`unsupported media type ${JSON.stringify(mime)}`);
		this.name = "MediaTypeError";
	}
}

/** Bytes over the cap — the route maps this to 413. */
export class MediaSizeError extends Error {
	readonly status = 413;

	constructor(bytes: number) {
		super(`media file is too large (${bytes} bytes; the cap is ${MEDIA_MAX_BYTES})`);
		this.name = "MediaSizeError";
	}
}

export interface AddMediaFile {
	bytes: Uint8Array;
	mime: string;
	filename: string;
}

interface MediaDbRow {
	id: string;
	owner_type: string;
	owner_id: string;
	kind: string;
	path: string;
	mime: string | null;
	bytes: number | null;
	duration_ms: number | null;
	ocr_text: string | null;
	transcript: string | null;
	ocr_state: string;
	created_at: string;
}

const MEDIA_COLUMNS =
	"id, owner_type, owner_id, kind, path, mime, bytes, duration_ms, ocr_text, transcript, ocr_state, created_at";

function toMedia(row: MediaDbRow): MediaRow {
	return {
		id: row.id,
		ownerType: row.owner_type as OwnerType,
		ownerId: row.owner_id,
		kind: row.kind as MediaKind,
		path: row.path,
		mime: row.mime,
		bytes: row.bytes,
		durationMs: row.duration_ms,
		ocrText: row.ocr_text,
		transcript: row.transcript,
		ocrState: row.ocr_state,
		createdAt: row.created_at,
	};
}

function mediaRow(id: string): MediaDbRow | undefined {
	return waffleDb().prepare(`SELECT ${MEDIA_COLUMNS} FROM media WHERE id = ?`).get(id) as
		| MediaDbRow
		| undefined;
}

function ownerExists(ownerType: MediaOwnerType, ownerId: string): boolean {
	const table = ownerType === "entry" ? "entries" : "tasks";
	return waffleDb().prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(ownerId) !== undefined;
}

/** The tenant's month folder: UTC, like every stored timestamp (design §7.1). */
function monthFolder(createdAt: string): { year: string; month: string } {
	const [year, month] = createdAt.slice(0, 7).split("-");
	return { year: year ?? "1970", month: month ?? "01" };
}

/**
 * Run `fn` under a savepoint. Atomic on its own, nestable inside a caller's
 * transaction (the route's idempotency wrapper), and safe to re-enter.
 */
function atomically<T>(fn: () => T): T {
	const db = waffleDb();
	db.exec("SAVEPOINT waffle_media");
	try {
		const result = fn();
		db.exec("RELEASE waffle_media");
		return result;
	} catch (error) {
		try {
			db.exec("ROLLBACK TO waffle_media");
			db.exec("RELEASE waffle_media");
		} catch {
			// A failed rollback must not mask the original error.
		}
		throw error;
	}
}

function normaliseMime(mime: string): string {
	return mime.trim().toLowerCase();
}

function kindFor(mime: string): MediaKind {
	return mime.startsWith("audio/") ? "audio" : "image";
}

/** The absolute path of an attachment's bytes (design §7.4). Throws 404 for
 *  an unknown id; the path is built from the stored row, never from input. */
export function mediaFilePath(id: string): string {
	const row = mediaRow(id);
	if (row === undefined) throw new WaffleNotFoundError("media");
	return path.join(PATHS.waffleMedia, row.path);
}

/** Read one media row, or null (the serve route's lookup). */
export function getMedia(id: string): MediaRow | null {
	const row = mediaRow(id);
	return row === undefined ? null : toMedia(row);
}

/**
 * Store one attachment for an entry or task.
 *
 * Validation is the store's, not the route's: an owner that does not exist,
 * a mime outside the allowlist, or bytes over the cap all fail before any
 * write. `filename` is accepted for the caller's convenience but is never
 * used to build a path or an extension.
 */
export function addMedia(
	ownerType: MediaOwnerType,
	ownerId: string,
	file: AddMediaFile,
): MediaRow {
	if (ownerType !== "entry" && ownerType !== "task") {
		throw new WaffleValidationError("ownerType must be entry or task");
	}
	const mime = normaliseMime(file.mime);
	const extension = MEDIA_MIME_EXTENSIONS[mime];
	if (extension === undefined) throw new MediaTypeError(file.mime);
	if (file.bytes.byteLength > MEDIA_MAX_BYTES) throw new MediaSizeError(file.bytes.byteLength);
	if (!ownerExists(ownerType, ownerId)) throw new WaffleNotFoundError(ownerType);

	const now = new Date();
	let written: string | null = null;

	let media: MediaRow;
	try {
		media = atomically(() => {
			const row = insertMedia(ownerType, ownerId, file.bytes, mime, extension, now);
			written = path.join(PATHS.waffleMedia, row.path);
			writeActivity({
				now,
				kind: "media.added",
				entityType: "media",
				entityId: row.id,
				payload: { ownerType, ownerId, mime, bytes: row.bytes },
			});
			return toMedia(row);
		});
	} catch (error) {
		if (written !== null) fs.rmSync(written, { force: true });
		throw error;
	}
	// Fired after the transaction so a listener that throws cannot roll it
	// back, and never on a failure.
	emit("waffle-changed", {});
	// Segment 08 (design §8.3): the attachment is queued for OCR or
	// transcription. A queue failure never fails the upload — the row and
	// bytes are already durable.
	queueMediaMlJob(media);
	return media;
}

/** Insert the row and write the bytes — caller holds the transaction. */
function insertMedia(
	ownerType: MediaOwnerType,
	ownerId: string,
	bytes: Uint8Array,
	mime: string,
	extension: string,
	now: Date,
): MediaDbRow {
	const id = newId(now.getTime());
	const createdAt = now.toISOString();
	const { year, month } = monthFolder(createdAt);
	const relative = path.join(year, month, `${id}.${extension}`);
	const directory = path.join(PATHS.waffleMedia, year, month);

	fs.mkdirSync(directory, { recursive: true });
	fs.writeFileSync(path.join(PATHS.waffleMedia, relative), bytes);

	const row: MediaDbRow = {
		id,
		owner_type: ownerType,
		owner_id: ownerId,
		kind: kindFor(mime),
		path: relative,
		mime,
		bytes: bytes.byteLength,
		duration_ms: null,
		ocr_text: null,
		transcript: null,
		ocr_state: "pending",
		created_at: createdAt,
	};
	waffleDb()
		.prepare(
			"INSERT INTO media (id, owner_type, owner_id, kind, path, mime, bytes, duration_ms, ocr_text, transcript, ocr_state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
		)
		.run(
			row.id,
			row.owner_type,
			row.owner_id,
			row.kind,
			row.path,
			row.mime,
			row.bytes,
			row.duration_ms,
			row.ocr_text,
			row.transcript,
			row.ocr_state,
			row.created_at,
		);
	return row;
}

/** Every attachment of one owner, oldest first (the drawer's thumb strip). */
export function listMedia(ownerType: MediaOwnerType, ownerId: string): MediaRow[] {
	const rows = waffleDb()
		.prepare(
			`SELECT ${MEDIA_COLUMNS} FROM media WHERE owner_type = ? AND owner_id = ? ORDER BY created_at ASC, id ASC`,
		)
		.all(ownerType, ownerId) as unknown as MediaDbRow[];
	return rows.map(toMedia);
}

/** Remove one attachment: row first, then bytes; a missing file is fine. */
export function deleteMedia(id: string): void {
	const now = new Date();
	atomically(() => {
		const row = mediaRow(id);
		if (row === undefined) throw new WaffleNotFoundError("media");
		waffleDb().prepare("DELETE FROM media WHERE id = ?").run(id);
		fs.rmSync(path.join(PATHS.waffleMedia, row.path), { force: true });
		// The OCR/transcript text this row contributed leaves the owner's
		// search row with it (segment 08).
		reindexMediaOwner(row.owner_type, row.owner_id);
		writeActivity({
			now,
			kind: "media.deleted",
			entityType: "media",
			entityId: id,
			payload: { ownerType: row.owner_type, ownerId: row.owner_id },
		});
	});
	emit("waffle-changed", {});
}

// ---------------------------------------------------------------------------
// Segment 08 — the ML surface (OCR / transcription results and re-indexing)
// ---------------------------------------------------------------------------

/** `media.ocr_state` vocabulary (segment 08 owns it, design §8.3). */
export type MediaMlState = "pending" | "running" | "done" | "failed" | "unavailable" | "no_speech";

/** What the OCR job learned; `failed` keeps the row and its bytes usable. */
export interface MediaOcrOutcome {
	state: "done" | "failed" | "unavailable" | "no_speech";
	text?: string | null;
	error?: string | null;
}

/** Queue the deferred model job for a fresh attachment (design §8.3).
 *  Cloud wave: nothing is queued when the model that would run it is not
 *  configured (no image-capable vision slot / no Deepgram key) — a job
 *  nothing can run would only flip the row to `unavailable` later. */
function queueMediaMlJob(media: MediaRow): void {
	const kind = media.kind === "image" ? "ocr" : media.kind === "audio" ? "transcribe" : null;
	if (kind === null) return;
	if (kind === "ocr" ? !visionOcrConfigured() : !cloudTranscriptionConfigured()) return;
	// One job PER ATTACHMENT: an entry with several pictures gets every
	// pending one queued right here (a job naming only its own id would let
	// the owner's next attachment ride the row as a stale retry).
	for (const mediaId of pendingMediaIds(media.ownerType as MediaOwnerType, media.ownerId)) {
		try {
			enqueueMlJob({
				kind,
				ownerType: media.ownerType,
				ownerId: media.ownerId,
				payload: { mediaId },
			});
		} catch (error) {
			console.error("[waffle] media ML enqueue failed (media kept):", error);
		}
	}
}

/** Transient state for the drawer ("running") — no activity, no event. */
export function setMediaMlState(id: string, state: MediaMlState): void {
	atomically(() => {
		const row = mediaRow(id);
		if (row === undefined) throw new WaffleNotFoundError("media");
		waffleDb().prepare("UPDATE media SET ocr_state = ? WHERE id = ?").run(state, id);
	});
}

/**
 * Persist an OCR result: `done` writes the text, `failed`/`unavailable`/
 * `no_speech` keep the row (and its bytes) usable. Both re-index the owner so a keyword
 * search can find the photo by the words on it (design §7.3), and emit
 * `waffle-changed` so the drawer refetches.
 */
export function applyMediaOcrResult(id: string, outcome: MediaOcrOutcome): MediaRow {
	const now = new Date();
	let updated: MediaRow | undefined;
	atomically(() => {
		const row = mediaRow(id);
		if (row === undefined) throw new WaffleNotFoundError("media");
		const text = outcome.state === "done" ? (outcome.text ?? "") : null;
		waffleDb()
			.prepare("UPDATE media SET ocr_state = ?, ocr_text = ? WHERE id = ?")
			.run(outcome.state, text, id);
		writeActivity({
			now,
			kind: "media.ocr",
			entityType: "media",
			entityId: id,
			payload: {
				state: outcome.state,
				ownerType: row.owner_type,
				ownerId: row.owner_id,
				chars: text?.length ?? 0,
				...(outcome.error === undefined || outcome.error === null ? {} : { error: outcome.error }),
			},
		});
		reindexMediaOwner(row.owner_type, row.owner_id);
		const after = mediaRow(id);
		if (after !== undefined) updated = toMedia(after);
	});
	if (updated === undefined) throw new WaffleNotFoundError("media");
	emit("waffle-changed", {});
	return updated;
}

/**
 * Terminal "we cannot process this" state (no provider configured):
 * the row stays exactly as usable as before, the state is honest, and
 * nothing is retried.
 */
export function applyMediaUnavailable(id: string, reason: string): MediaRow {
	const now = new Date();
	let updated: MediaRow | undefined;
	atomically(() => {
		const row = mediaRow(id);
		if (row === undefined) throw new WaffleNotFoundError("media");
		// The text column carries the reason: the strip tells a stored-but-
		// rejected key apart from a missing one (the enqueue gate is false
		// for a bad key, exactly like for no key).
		const text = reason.trim() === "" ? null : reason.slice(0, 500);
		waffleDb().prepare("UPDATE media SET ocr_state = 'unavailable', ocr_text = ? WHERE id = ?").run(text, id);
		writeActivity({
			now,
			kind: "media.ml_unavailable",
			entityType: "media",
			entityId: id,
			payload: {
				ownerType: row.owner_type,
				ownerId: row.owner_id,
				reason: reason.slice(0, 500),
			},
		});
		const after = mediaRow(id);
		if (after !== undefined) updated = toMedia(after);
	});
	if (updated === undefined) throw new WaffleNotFoundError("media");
	emit("waffle-changed", {});
	return updated;
}

/** Persist a transcript + its duration, then re-index the owner. An empty
 *  transcript is `no_speech` — the provider worked, the clip just holds no
 *  words — never `unavailable` (that copy blames a missing provider). */
export function applyMediaTranscript(id: string, transcript: string, durationMs: number): MediaRow {
	const now = new Date();
	let updated: MediaRow | undefined;
	const state = transcript.trim() === "" ? "no_speech" : "done";
	atomically(() => {
		const row = mediaRow(id);
		if (row === undefined) throw new WaffleNotFoundError("media");
		const duration = Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs) : null;
		waffleDb()
			.prepare("UPDATE media SET transcript = ?, duration_ms = ?, ocr_state = ? WHERE id = ?")
			.run(transcript, duration, state, id);
		writeActivity({
			now,
			kind: "media.transcript",
			entityType: "media",
			entityId: id,
			payload: {
				ownerType: row.owner_type,
				ownerId: row.owner_id,
				chars: transcript.length,
				durationMs: duration,
			},
		});
		reindexMediaOwner(row.owner_type, row.owner_id);
		const after = mediaRow(id);
		if (after !== undefined) updated = toMedia(after);
	});
	if (updated === undefined) throw new WaffleNotFoundError("media");
	emit("waffle-changed", {});
	return updated;
}

/**
 * The next attachment of one owner/kind the ML queue has not finished.
 * Used only when a job row lost its payload (a reindex-era row): jobs
 * normally name their exact media id.
 */
export function findPendingMedia(
	ownerType: MediaOwnerType,
	ownerId: string,
	kind: MediaKind,
): MediaRow | null {
	const row = waffleDb()
		.prepare(
			`SELECT ${MEDIA_COLUMNS} FROM media WHERE owner_type = ? AND owner_id = ? AND kind = ? AND ocr_state <> 'done' ORDER BY created_at ASC, id ASC LIMIT 1`,
		)
		.get(ownerType, ownerId, kind) as MediaDbRow | undefined;
	return row === undefined ? null : toMedia(row);
}

/** The media rows a fresh OCR/transcribe job should name: work is only
 *  queued for an attachment still `pending` (a row already running, done,
 *  failed or unavailable is never re-claimed by a later attachment's job). */
export function pendingMediaIds(ownerType: MediaOwnerType, ownerId: string): string[] {
	const rows = waffleDb()
		.prepare(
			"SELECT id FROM media WHERE owner_type = ? AND owner_id = ? AND ocr_state = 'pending' ORDER BY created_at ASC, id ASC",
		)
		.all(ownerType, ownerId) as unknown as { id: string }[];
	return rows.map((row) => row.id);
}

/** The OCR/transcript words that belong in the owner's search row. */
function mediaSearchText(ownerType: MediaOwnerType, ownerId: string): string {
	return listMedia(ownerType, ownerId)
		// An unavailable row's ocr_text is its REASON ("Deepgram rejected the
		// key (401)") — only a row's words enter the keyword index.
		.map((row) => (row.ocrState === "unavailable" ? (row.transcript ?? "") : (row.ocrText ?? row.transcript ?? "")))
		.map((text) => text.trim())
		.filter((text) => text !== "")
		.join("\n");
}

/**
 * Re-index an entry/task WITH its attachments' words in `extra`.
 *
 * WHY THIS DUPLICATES 05/09's COMPOSITION: `search-index.ts` exposes only
 * `indexRow`, and `composeEntryExtra`/`indexTask` are private to 05/09 —
 * files this segment does not own. The composition below mirrors them
 * exactly (entry: kind + collection + tag names; task: project + section +
 * label names) and appends the OCR text/transcripts. A later refactor
 * should export one compose helper from search-index.ts and delete this.
 */
function reindexMediaOwner(ownerType: string, ownerId: string): void {
	if (ownerType !== "entry" && ownerType !== "task") return;
	const db = waffleDb();
	const mediaText = mediaSearchText(ownerType, ownerId);

	if (ownerType === "entry") {
		const row = db
			.prepare("SELECT kind, title, body, why, collection_id FROM entries WHERE id = ?")
			.get(ownerId) as
			| { kind: string; title: string; body: string; why: string | null; collection_id: string | null }
			| undefined;
		if (row === undefined) return;
		const collection =
			row.collection_id === null
				? ""
				: ((db.prepare("SELECT name FROM collections WHERE id = ?").get(row.collection_id) as
						| { name: string }
						| undefined)?.name ?? "");
		const tags = db
			.prepare(
				"SELECT t.name AS name FROM tags t JOIN entry_tags et ON et.tag_id = t.id WHERE et.entry_id = ? ORDER BY t.name",
			)
			.all(ownerId) as unknown as { name: string }[];
		indexRow({
			ownerType: "entry",
			ownerId,
			title: row.title,
			body: [row.body, row.why ?? ""].filter((part) => part !== "").join("\n"),
			extra: [row.kind, collection, ...tags.map((tag) => tag.name), mediaText]
				.filter((part) => part !== "")
				.join(" "),
		});
		return;
	}

	const row = db
		.prepare("SELECT title, notes, project_id, section_id FROM tasks WHERE id = ?")
		.get(ownerId) as
		| { title: string; notes: string; project_id: string | null; section_id: string | null }
		| undefined;
	if (row === undefined) return;
	const project =
		row.project_id === null
			? ""
			: ((db.prepare("SELECT name FROM projects WHERE id = ?").get(row.project_id) as
					| { name: string }
					| undefined)?.name ?? "");
	const section =
		row.section_id === null
			? ""
			: ((db.prepare("SELECT name FROM sections WHERE id = ?").get(row.section_id) as
					| { name: string }
					| undefined)?.name ?? "");
	const labels = db
		.prepare(
			"SELECT t.name AS name FROM tags t JOIN task_tags tt ON tt.tag_id = t.id WHERE tt.task_id = ? ORDER BY t.name",
		)
		.all(ownerId) as unknown as { name: string }[];
	indexRow({
		ownerType: "task",
		ownerId,
		title: row.title,
		body: row.notes,
		extra: [project, section, ...labels.map((label) => label.name), mediaText]
			.filter((part) => part !== "")
			.join(" "),
	});
}
