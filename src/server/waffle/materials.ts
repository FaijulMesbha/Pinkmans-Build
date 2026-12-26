/**
 * COURSE MATERIAL — the upload/parse store (segment 23, language addendum
 * L5/L6; design §7.2's academic family).
 *
 * A material is a FILE plus DETERMINISTICALLY parsed segments — never a
 * graph extraction. Upload writes the original, `parseMaterial` calls the
 * one parser (`parseSource`, segment 01/M1 — do not duplicate it), stores
 * `segments.json` + `text.md` beside the original, inserts one
 * `material_segments` row per segment and indexes each row for search.
 * Teaching reads the stored text; extracting a textbook into the knowledge
 * graph stays an explicit per-chapter action, out of scope here.
 *
 * LAYOUT: `data/materials/<id>/original.<ext>`, `segments.json`, `text.md`.
 * Everything is derived from the row id (which is generated here), so a
 * request can never name a path. `file_path`/`text_path` are stored RELATIVE
 * to the data dir, so a snapshot restores into a different directory; the
 * store returns absolute paths because the teacher chat is told to read
 * `text_path` directly (task 23.5). Rows from before this rule hold absolute
 * paths and still resolve.
 *
 * SEGMENTS ARE ROWS: a 300-page book is thousands of `material_segments`
 * rows and thousands of one-row search postings, never one DB blob. A
 * re-parse replaces its own rows in ONE transaction (ids from the old rows,
 * then delete + insert), so a half-parsed book is never visible.
 *
 * A FAILED PARSE KEEPS THE UPLOAD: the row flips to `failed` with the
 * message in `parse_error` and the original file untouched, so the UI can
 * offer "parse again" instead of making the learner upload twice.
 *
 * Every mutation writes one `activity` row and emits exactly one
 * `waffle-changed` (notify-then-fetch). Writes accept an optional
 * `idempotencyKey` and a replay writes nothing.
 */

import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import { parseSource, type ParsedSegment } from "../../agent/subagents/source-parse.ts";
import { emit } from "../../core/events.ts";
import { newId } from "../../core/waffle/ids.ts";
import type {
	Material,
	MaterialKind,
	MaterialLanguage,
	MaterialSegment,
	MaterialStatus,
} from "../../core/waffle/types.ts";
import { readLanguage } from "./academic.ts";
import { writeActivity } from "./activity.ts";
import { waffleDb, withTx } from "./db.ts";
import { WaffleNotFoundError, WaffleValidationError } from "./entries.ts";
import { applyIdempotent, requestFingerprint } from "./idempotency.ts";
import { indexMaterialSegment, removeRow } from "./search-index.ts";

/**
 * 60 MB — enforced in the store, not only the route. Must stay at least 4 MB
 * below next.config.ts's `experimental.proxyClientMaxBodySize` (64 MB) so a
 * capped upload still fits once multipart framing is added; the proxy
 * truncates larger bodies silently.
 */
export const MATERIAL_MAX_BYTES = 60 * 1024 * 1024;

/** The MIME allowlist. Anything else is a 415 at the route (and here). */
export const MATERIAL_MIME_EXTENSIONS: Readonly<Record<string, string>> = Object.freeze({
	"application/pdf": "pdf",
	"application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
	"text/markdown": "md",
	"text/x-markdown": "md",
	"text/plain": "txt",
});

/** The extensions `parseSource` understands, normalized. */
const PARSEABLE_EXTENSIONS: ReadonlySet<string> = new Set(["pdf", "pptx", "docx", "md", "markdown", "txt"]);

/** Bytes over the cap — the route maps this to 413. */
export class MaterialSizeError extends Error {
	readonly status = 413;

	constructor(bytes: number) {
		super(`material file is too large (${bytes} bytes; the cap is ${MATERIAL_MAX_BYTES})`);
		this.name = "MaterialSizeError";
	}
}

/** A MIME/extension outside the allowlist — the route maps this to 415. */
export class MaterialTypeError extends Error {
	readonly status = 415;

	constructor(kind: string) {
		super(`unsupported material type ${JSON.stringify(kind)}`);
		this.name = "MaterialTypeError";
	}
}

export const MATERIAL_KINDS: readonly MaterialKind[] = ["book", "slides", "notes", "study_plan"];
export const MATERIAL_LANGUAGES: readonly MaterialLanguage[] = ["ar", "ms", "en"];

/** Where every material directory lives (`data/materials`). */
export function materialsRoot(): string {
	return path.join(PATHS.data, "materials");
}

/** One material's directory: `data/materials/<id>`. */
export function materialDir(id: string): string {
	return path.join(materialsRoot(), id);
}

/** The supported extension of an upload: its filename first, then its MIME.
 *  Returns null when neither names a type `parseSource` can read. */
export function resolveMaterialExtension(
	filename: string | null | undefined,
	mime: string | null | undefined,
): string | null {
	const fromName = (filename ?? "").toLowerCase().match(/\.([a-z0-9]{1,8})$/)?.[1] ?? null;
	if (fromName !== null && PARSEABLE_EXTENSIONS.has(fromName)) {
		return fromName === "markdown" ? "md" : fromName;
	}
	const fromMime = mime === null || mime === undefined ? null : MATERIAL_MIME_EXTENSIONS[mime];
	return fromMime ?? null;
}

export type MaterialKindInput = MaterialKind | string;

function validKind(kind: MaterialKindInput): MaterialKind {
	if (!MATERIAL_KINDS.includes(kind as MaterialKind)) {
		throw new WaffleValidationError(`kind must be ${MATERIAL_KINDS.join(", ")}`);
	}
	return kind as MaterialKind;
}

function validLanguage(value: MaterialLanguage | string | null | undefined): MaterialLanguage | null {
	if (value === null || value === undefined || value === "") return null;
	if (!MATERIAL_LANGUAGES.includes(value as MaterialLanguage)) {
		throw new WaffleValidationError("language must be ar, ms or en");
	}
	return value as MaterialLanguage;
}

function requireText(value: string, field: string): string {
	const text = value.trim();
	if (text === "") throw new WaffleValidationError(`${field} must not be empty`);
	return text;
}

function assertSize(bytes: number): void {
	if (!Number.isFinite(bytes) || bytes < 0) {
		throw new WaffleValidationError("bytes must be a non-negative number");
	}
	if (bytes > MATERIAL_MAX_BYTES) throw new MaterialSizeError(bytes);
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

interface MaterialDbRow {
	id: string;
	course_id: string | null;
	kind: string;
	title: string;
	language: string | null;
	original_name: string | null;
	file_path: string;
	text_path: string | null;
	bytes: number | null;
	pages: number | null;
	status: string;
	parse_error: string | null;
	created_at: string;
	updated_at: string;
}

interface SegmentDbRow {
	id: string;
	material_id: string;
	ord: number;
	anchor: string;
	label: string;
	page: number | null;
	text: string;
}

const MATERIAL_COLUMNS =
	"id, course_id, kind, title, language, original_name, file_path, text_path, bytes, pages, status, parse_error, created_at, updated_at";
const SEGMENT_COLUMNS = "id, material_id, ord, anchor, label, page, text";

/**
 * Stored paths are relative to the data dir, so a snapshot restores into a
 * different directory without pointing at the live tree. Rows written before
 * that change hold absolute paths and still resolve. The public Material
 * carries absolute paths because the teacher chat is told to read `textPath`.
 */
function absoluteMaterialPath(stored: string): string {
	return path.isAbsolute(stored) ? stored : path.join(PATHS.data, stored);
}

function storedMaterialPath(absolute: string): string {
	return path.relative(PATHS.data, absolute).split(path.sep).join("/");
}

function toMaterial(row: MaterialDbRow): Material {
	return {
		id: row.id,
		courseId: row.course_id,
		kind: row.kind as MaterialKind,
		title: row.title,
		language: readLanguage(row.language),
		originalName: row.original_name,
		filePath: absoluteMaterialPath(row.file_path),
		textPath: row.text_path === null ? null : absoluteMaterialPath(row.text_path),
		bytes: row.bytes,
		pages: row.pages,
		status: row.status as MaterialStatus,
		parseError: row.parse_error,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function toSegment(row: SegmentDbRow): MaterialSegment {
	return {
		id: row.id,
		materialId: row.material_id,
		ord: row.ord,
		anchor: row.anchor,
		label: row.label,
		page: row.page,
		text: row.text,
	};
}

function materialRow(id: string): MaterialDbRow | undefined {
	return waffleDb().prepare(`SELECT ${MATERIAL_COLUMNS} FROM materials WHERE id = ?`).get(id) as
		| MaterialDbRow
		| undefined;
}

function requireMaterialRow(id: string): MaterialDbRow {
	const row = materialRow(id);
	if (row === undefined) throw new WaffleNotFoundError("material");
	return row;
}

/** The course's target language, which a new material inherits. */
function courseLanguage(courseId: string): MaterialLanguage | null {
	const row = waffleDb().prepare("SELECT language FROM courses WHERE id = ?").get(courseId) as
		| { language: string | null }
		| undefined;
	if (row === undefined) throw new WaffleNotFoundError("course");
	return readLanguage(row.language);
}

// ---------------------------------------------------------------------------
// Shared write plumbing
// ---------------------------------------------------------------------------

export interface MaterialWriteOptions {
	idempotencyKey?: string;
	deviceId?: string;
	now?: Date;
}

function runWrite<T>(opts: MaterialWriteOptions, fingerprint: string, fn: () => T): T {
	const key = opts.idempotencyKey;
	return key === undefined || key === ""
		? withTx(waffleDb(), fn)
		: applyIdempotent(key, opts.deviceId ?? null, fn, fingerprint);
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export interface CreateMaterialInput {
	/** Required by the route; the schema allows NULL for a stray file. */
	courseId?: string | null;
	kind: MaterialKindInput;
	title: string;
	/** Omitted → the course's language is inherited. */
	language?: MaterialLanguage | string | null;
	filename?: string | null;
	mime?: string | null;
	bytes: Uint8Array;
	/** Extra provenance for the idempotency fingerprint (the HTTP size). */
	totalBytes?: number;
}

/**
 * Store one upload: `data/materials/<id>/original.<ext>` plus the
 * `materials` row, status `uploaded`. Parsing is a separate, explicit step
 * (`parseMaterial`) so a big book never blocks the request that accepted it.
 */
export function createMaterial(input: CreateMaterialInput, opts: MaterialWriteOptions = {}): Material {
	const now = opts.now ?? new Date();
	const kind = validKind(input.kind);
	const title = requireText(input.title, "title");
	const bytes = input.bytes;
	assertSize(bytes.byteLength);
	const extension = resolveMaterialExtension(input.filename, input.mime);
	if (extension === null) {
		throw new MaterialTypeError(input.mime ?? input.filename ?? "");
	}
	const courseId = input.courseId ?? null;
	const language =
		input.language === undefined || input.language === null || input.language === ""
			? courseId === null
				? null
				: courseLanguage(courseId)
			: validLanguage(input.language);
	if (courseId === null) {
		// A course-less material is not a thing in this product; the route
		// requires the id, and the column stays nullable for schema honesty.
		throw new WaffleValidationError("courseId is required");
	}

	const id = newId(now.getTime());
	const dir = materialDir(id);
	const filePath = path.join(dir, `original.${extension}`);
	let changed = false;

	const material = runWrite(
		opts,
		requestFingerprint({
			courseId,
			kind,
			title,
			language,
			filename: input.filename ?? "",
			bytes: input.totalBytes ?? bytes.byteLength,
		}),
		() => {
			fs.mkdirSync(dir, { recursive: true });
			try {
				fs.writeFileSync(filePath, bytes);
				waffleDb()
					.prepare(
						`INSERT INTO materials (${MATERIAL_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					)
					.run(
						id,
						courseId,
						kind,
						title,
						language,
						input.filename ?? null,
						storedMaterialPath(filePath),
						null,
						bytes.byteLength,
						null,
						"uploaded",
						null,
						now.toISOString(),
						now.toISOString(),
					);
			} catch (error) {
				// Never leave bytes behind when the row did not land.
				fs.rmSync(dir, { recursive: true, force: true });
				throw error;
			}
			writeActivity({
				now,
				kind: "material.created",
				entityType: "material",
				entityId: id,
				payload: { kind, courseId, language, bytes: bytes.byteLength },
			});
			changed = true;
			return toMaterial(requireMaterialRow(id));
		},
	);
	if (changed) emit("waffle-changed", {});
	return material;
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

function provenanceOf(segment: ParsedSegment): number | null {
	return segment.page ?? segment.slide ?? null;
}

/** The flag the parser asks the UI to show instead of silently empty text
 *  (segment 23 pitfall: an Arabic page that failed must be visible). */
export const BROKEN_TEXT_LAYER_FLAG = "text layer may be broken — OCR this page";

/** The human label the row stores: the parser's label, falling back to the
 *  anchor so "page 42" is always present for the UI — plus the OCR flag when
 *  the parser reported that page in `scannedPages`. */
function labelOf(segment: ParsedSegment, scannedPages: readonly number[]): string {
	const base = segment.label.trim() === "" ? segment.anchor : segment.label;
	const page = provenanceOf(segment);
	return page !== null && scannedPages.includes(page) ? `${base} · ${BROKEN_TEXT_LAYER_FLAG}` : base;
}

interface ParseOutcome {
	material: Material;
	/** The parser's own error message when the parse failed. */
	error: string | null;
}

/**
 * Parse a stored material with the ONE parser (`parseSource`), replace its
 * segments + index rows, and record the outcome. A parse failure is a
 * recorded state, not a thrown request: the material flips to `failed` and
 * the upload stays usable for a re-parse.
 *
 * Never runs LLM extraction (the whole point of L5).
 */
export async function parseMaterial(
	id: string,
	opts: MaterialWriteOptions = {},
): Promise<ParseOutcome> {
	const row = requireMaterialRow(id);
	let parsed: Awaited<ReturnType<typeof parseSource>> | null = null;
	let parseError: string | null = null;
	try {
		const sourcePath = absoluteMaterialPath(row.file_path);
		const bytes = fs.readFileSync(sourcePath);
		assertSize(bytes.byteLength);
		parsed = await parseSource(sourcePath, new Uint8Array(bytes));
		if (parsed.segments.length === 0) {
			throw new Error("the parser produced no segments");
		}
	} catch (error) {
		parseError = error instanceof Error ? error.message : String(error);
	}

	const now = opts.now ?? new Date();
	const at = now.toISOString();
	let changed = false;

	const material = runWrite(opts, requestFingerprint({ id, parse: true }), () => {
		const db = waffleDb();
		const current = requireMaterialRow(id);

		if (parsed === null) {
			db.prepare(
				"UPDATE materials SET status = 'failed', parse_error = ?, updated_at = ? WHERE id = ?",
			).run(parseError, at, id);
			writeActivity({
				now,
				kind: "material.parse_failed",
				entityType: "material",
				entityId: id,
				payload: { error: parseError },
			});
			changed = true;
			return toMaterial(requireMaterialRow(id));
		}

		const segments = parsed.segments;
		const scannedPages = parsed.scannedPages;
		const provenance = new Set(
			segments.map(provenanceOf).filter((page): page is number => page !== null),
		);
		const dir = materialDir(id);
		const textPath = path.join(dir, "text.md");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(textPath, parsed.text, "utf8");
		fs.writeFileSync(path.join(dir, "segments.json"), JSON.stringify(segments, null, 2), "utf8");

		// Idempotent re-parse (pitfall): drop the OLD segment index rows and
		// rows, insert the new ones — all inside the write's transaction.
		const old = db
			.prepare("SELECT id FROM material_segments WHERE material_id = ?")
			.all(id) as unknown as { id: string }[];
		for (const segment of old) removeRow("material_segment", segment.id);
		db.prepare("DELETE FROM material_segments WHERE material_id = ?").run(id);

		const insert = db.prepare(
			`INSERT INTO material_segments (${SEGMENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		);
		segments.forEach((segment, index) => {
			const segmentId = newId(now.getTime() + index);
			insert.run(
				segmentId,
				id,
				index + 1,
				segment.anchor,
				labelOf(segment, scannedPages),
				provenanceOf(segment),
				segment.text,
			);
			indexMaterialSegment({
				segmentId,
				materialTitle: current.title,
				text: segment.text,
				anchor: segment.anchor,
				label: labelOf(segment, scannedPages),
				language: current.language,
			});
		});

		db.prepare(
			"UPDATE materials SET text_path = ?, pages = ?, status = 'parsed', parse_error = NULL, updated_at = ? WHERE id = ?",
		).run(storedMaterialPath(textPath), provenance.size === 0 ? null : provenance.size, at, id);
		writeActivity({
			now,
			kind: "material.parsed",
			entityType: "material",
			entityId: id,
			payload: { segments: segments.length, pages: provenance.size },
		});
		changed = true;
		return toMaterial(requireMaterialRow(id));
	});
	if (changed) emit("waffle-changed", {});
	return { material, error: parseError };
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

/** Remove a material: its segments, its index rows, its row and its
 *  directory. The search result disappears with it (acceptance). */
export function deleteMaterial(id: string, opts: MaterialWriteOptions = {}): void {
	const now = opts.now ?? new Date();
	const dir = materialDir(id);
	let changed = false;
	runWrite(opts, requestFingerprint({ id, delete: true }), () => {
		requireMaterialRow(id);
		const segments = waffleDb()
			.prepare("SELECT id FROM material_segments WHERE material_id = ?")
			.all(id) as unknown as { id: string }[];
		for (const segment of segments) removeRow("material_segment", segment.id);
		waffleDb().prepare("DELETE FROM material_segments WHERE material_id = ?").run(id);
		waffleDb().prepare("DELETE FROM materials WHERE id = ?").run(id);
		writeActivity({ now, kind: "material.deleted", entityType: "material", entityId: id, payload: { segments: segments.length } });
		changed = true;
	});
	if (changed) {
		fs.rmSync(dir, { recursive: true, force: true });
		emit("waffle-changed", {});
	}
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** One material, or null. */
export function getMaterial(id: string): Material | null {
	const row = materialRow(id);
	return row === undefined ? null : toMaterial(row);
}

/** Newest first; `courseId` narrows to one course's shelf. */
export function listMaterials(courseId?: string | null): Material[] {
	const sql =
		courseId === undefined || courseId === null
			? `SELECT ${MATERIAL_COLUMNS} FROM materials ORDER BY created_at DESC, id DESC`
			: `SELECT ${MATERIAL_COLUMNS} FROM materials WHERE course_id = ? ORDER BY created_at DESC, id DESC`;
	const rows = (
		courseId === undefined || courseId === null
			? waffleDb().prepare(sql).all()
			: waffleDb().prepare(sql).all(courseId)
	) as unknown as MaterialDbRow[];
	return rows.map(toMaterial);
}

/** A material's segments in reading order (the viewer and the detail route). */
export function listMaterialSegments(id: string): MaterialSegment[] {
	const rows = waffleDb()
		.prepare(`SELECT ${SEGMENT_COLUMNS} FROM material_segments WHERE material_id = ? ORDER BY ord`)
		.all(id) as unknown as SegmentDbRow[];
	return rows.map(toSegment);
}
