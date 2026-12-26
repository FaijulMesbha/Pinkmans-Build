/**
 * THE SEARCH INDEX (segment 05, design §7.2 `search_index`/`search_fts`,
 * §7.3, plan 05.3).
 *
 * ONE store-maintained external-content FTS5 index over every searchable
 * object (entries, tasks, courses, assessments, readings, lectures). The
 * store writes it explicitly — there are no triggers — so the same index
 * serves keyword search from segment 15, the phone, and the resurfacing
 * card without a second implementation.
 *
 * MAINTENANCE IS DELIBERATE: FTS5 external-content tables do not see
 * writes to the content table (`search_index`) by themselves. Inserting a
 * row therefore inserts the matching `search_fts` row, updating one first
 * issues the special `'delete'` command with the OLD values, and removing
 * one deletes both. `rebuildSearchIndex()` drops and re-derives the whole
 * index from the six source tables — the startup repair design §7.3 asks
 * for when the row count diverges.
 *
 * TRANSACTIONS: these helpers use a named SAVEPOINT, which nests safely
 * inside a caller's transaction (the capture write) and commits on its own
 * when there is none. That keeps every index update all-or-nothing without
 * a second connection or a nested BEGIN.
 *
 * TEXT IS THE SEARCH FORM (segment 22, language addendum L1/L2): every
 * write stores `normalizeForSearch(...)` of the title/body/extra, and every
 * query is folded the same way, so a vocalised Arabic word, its bare form
 * and a PDF's presentation forms are one posting list. The DISPLAY text is
 * never touched — it stays in the source tables (the search form is a
 * projection; see `src/core/waffle/normalize.ts`). Bangla combining marks
 * survive `remove_diacritics 0` and the normalizer leaves them alone, so
 * Bangla search behaves exactly as it did before. Ranking is
 * `bm25(search_fts, 4, 1, 2)` — title, body, extra — exposed as the raw bm25
 * score (LOWER IS BETTER); segment 15 owns the recency boost and the fusion.
 */

import { normalizeForSearch } from "../../core/waffle/normalize.ts";
import type { IndexOwnerType } from "../../core/waffle/types.ts";
import { waffleDb } from "./db.ts";

const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 200;

/** The one fold: index and query both go through it (task 22.2). */
const searchForm = normalizeForSearch;

/** Run `fn` under a savepoint: atomic alone, nestable inside a caller's tx. */
function atomically<T>(fn: () => T): T {
	const db = waffleDb();
	db.exec("SAVEPOINT waffle_search_index");
	try {
		const result = fn();
		db.exec("RELEASE waffle_search_index");
		return result;
	} catch (error) {
		try {
			db.exec("ROLLBACK TO waffle_search_index");
			db.exec("RELEASE waffle_search_index");
		} catch {
			// A failed rollback must not mask the original error.
		}
		throw error;
	}
}

interface StoredIndexRow {
	rowid: number;
	title: string | null;
	body: string | null;
	extra: string | null;
}

function insertFts(rowid: number, title: string, body: string, extra: string): void {
	waffleDb()
		.prepare("INSERT INTO search_fts (rowid, title, body, extra) VALUES (?, ?, ?, ?)")
		.run(rowid, title, body, extra);
}

/** Remove a row from the FTS index using the values it was indexed with. */
function deleteFts(row: StoredIndexRow): void {
	waffleDb()
		.prepare(
			"INSERT INTO search_fts (search_fts, rowid, title, body, extra) VALUES ('delete', ?, ?, ?, ?)",
		)
		.run(row.rowid, row.title ?? "", row.body ?? "", row.extra ?? "");
}

function storedRow(ownerType: IndexOwnerType, ownerId: string): StoredIndexRow | undefined {
	return waffleDb()
		.prepare("SELECT rowid, title, body, extra FROM search_index WHERE owner_type = ? AND owner_id = ?")
		.get(ownerType, ownerId) as StoredIndexRow | undefined;
}

export interface IndexRowInput {
	ownerType: IndexOwnerType;
	ownerId: string;
	title: string;
	body: string;
	extra: string;
}

/** Upsert one object's index row (and its FTS row). */
export function indexRow(r: IndexRowInput): void {
	const title = searchForm(r.title);
	const body = searchForm(r.body);
	const extra = searchForm(r.extra);

	atomically(() => {
		const existing = storedRow(r.ownerType, r.ownerId);
		if (existing !== undefined) {
			deleteFts(existing);
			waffleDb()
				.prepare("UPDATE search_index SET title = ?, body = ?, extra = ? WHERE rowid = ?")
				.run(title, body, extra, existing.rowid);
			insertFts(existing.rowid, title, body, extra);
			return;
		}
		const info = waffleDb()
			.prepare(
				"INSERT INTO search_index (owner_type, owner_id, title, body, extra) VALUES (?, ?, ?, ?, ?)",
			)
			.run(r.ownerType, r.ownerId, title, body, extra);
		insertFts(Number(info.lastInsertRowid), title, body, extra);
	});
}

/** Drop one object from the index (hard delete, or a media re-index). */
export function removeRow(ownerType: IndexOwnerType, ownerId: string): void {
	atomically(() => {
		const existing = storedRow(ownerType, ownerId);
		if (existing === undefined) return;
		deleteFts(existing);
		waffleDb().prepare("DELETE FROM search_index WHERE rowid = ?").run(existing.rowid);
	});
}

// ---------------------------------------------------------------------------
// Course material segments (segment 23, language addendum L5)
// ---------------------------------------------------------------------------

/** One parsed material segment as the index sees it: the material's title
 *  is the indexed title, the segment's text the body, and anchor + label +
 *  language the extra. Never a whole book in one row — segments are rows. */
export interface MaterialSegmentIndexInput {
	segmentId: string;
	materialTitle: string;
	text: string;
	anchor: string;
	label: string;
	language: string | null;
}

/** The one projection of a material segment (upsert and rebuild share it). */
export function materialSegmentIndexRow(segment: MaterialSegmentIndexInput): IndexRowInput {
	return {
		ownerType: "material_segment",
		ownerId: segment.segmentId,
		title: segment.materialTitle,
		body: segment.text,
		extra: [segment.anchor, segment.label, segment.language ?? ""]
			.filter((part) => part !== "")
			.join(" "),
	};
}

/** Upsert ONE material segment's index row (the parse path). */
export function indexMaterialSegment(segment: MaterialSegmentIndexInput): void {
	indexRow(materialSegmentIndexRow(segment));
}

/** Every parsed segment, joined to its material's title + language. */
export function materialSegmentRows(): MaterialSegmentIndexInput[] {
	const rows = waffleDb()
		.prepare(
			"SELECT s.id AS segment_id, m.title AS material_title, s.text AS text, s.anchor AS anchor, s.label AS label, m.language AS language " +
				"FROM material_segments s JOIN materials m ON m.id = s.material_id ORDER BY s.material_id, s.ord",
		)
		.all() as unknown as {
		segment_id: string;
		material_title: string;
		text: string;
		anchor: string;
		label: string;
		language: string | null;
	}[];
	return rows.map((row) => ({
		segmentId: row.segment_id,
		materialTitle: row.material_title,
		text: row.text,
		anchor: row.anchor,
		label: row.label,
		language: row.language,
	}));
}

/** Insert one segment through `rebuildSearchIndex`'s local `add`. */
function addMaterialSegmentRow(
	add: (ownerType: IndexOwnerType, ownerId: string, title: string, body: string, extra: string) => void,
	segment: MaterialSegmentIndexInput,
): void {
	add(
		"material_segment",
		segment.segmentId,
		segment.materialTitle,
		segment.text,
		[segment.anchor, segment.label, segment.language ?? ""].filter((part) => part !== "").join(" "),
	);
}

/** Compose the searchable text of one object from its sources. */
function composeEntryExtra(entry: {
	kind: string;
	collection_id: string | null;
	id: string;
}): string {
	const db = waffleDb();
	const collection =
		entry.collection_id === null
			? undefined
			: (db.prepare("SELECT name FROM collections WHERE id = ?").get(entry.collection_id) as
					| { name: string }
					| undefined);
	const tags = db
		.prepare(
			"SELECT t.name AS name FROM tags t JOIN entry_tags et ON et.tag_id = t.id WHERE et.entry_id = ? ORDER BY t.name",
		)
		.all(entry.id) as unknown as { name: string }[];
	return [entry.kind, collection?.name ?? "", ...tags.map((tag) => tag.name)]
		.filter((part) => part !== "")
		.join(" ");
}

/** The OCR/transcript words that belong in an owner's `extra` — the SAME
 *  projection the live media re-index uses (`mediaSearchText` in
 *  `media.ts`): `ocr_text ?? transcript` (an unavailable row contributes its
 *  transcript only), trimmed, one line per attachment,
 *  in `(created_at, id)` order. ONE read for a whole rebuild. */
function mediaTextByOwner(): Map<string, string> {
	const rows = waffleDb()
		.prepare(
			"SELECT owner_type, owner_id, ocr_text, transcript, ocr_state FROM media ORDER BY created_at ASC, id ASC",
		)
		.all() as unknown as {
		owner_type: string;
		owner_id: string;
		ocr_text: string | null;
		transcript: string | null;
		ocr_state: string;
	}[];
	const byOwner = new Map<string, string>();
	for (const row of rows) {
		// `unavailable` rows carry a REASON in ocr_text (media.ts) — words are
		// only what a done row wrote.
		const text = row.ocr_state === "unavailable" ? (row.transcript ?? "") : (row.ocr_text ?? row.transcript ?? "");
		if (text.trim() === "") continue;
		const key = `${row.owner_type}:${row.owner_id}`;
		const previous = byOwner.get(key);
		byOwner.set(key, previous === undefined ? text : `${previous}\n${text}`);
	}
	return byOwner;
}

/**
 * Rebuild the whole index from the six source tables (design §7.3: the
 * startup repair when the index diverges). Returns the number of rows
 * written. Rows whose source table is empty simply do not appear.
 */
export function rebuildSearchIndex(): number {
	return atomically(() => {
		const db = waffleDb();
		db.prepare("DELETE FROM search_index").run();
		let rows = 0;

		const insert = db.prepare(
			"INSERT INTO search_index (owner_type, owner_id, title, body, extra) VALUES (?, ?, ?, ?, ?)",
		);
		const add = (ownerType: IndexOwnerType, ownerId: string, title: string, body: string, extra: string) => {
			insert.run(ownerType, ownerId, searchForm(title), searchForm(body), searchForm(extra));
			rows += 1;
		};
		// Task 26.7: a rebuild must not lose photo OCR or voice transcripts.
		// The live media re-index appends them; the rebuild re-derives them
		// with the same projection (one read for the whole rebuild).
		const mediaText = mediaTextByOwner();

		const entries = db
			.prepare("SELECT id, kind, title, body, why, collection_id FROM entries")
			.all() as unknown as {
			id: string;
			kind: string;
			title: string;
			body: string;
			why: string | null;
			collection_id: string | null;
		}[];
		for (const entry of entries) {
			add(
				"entry",
				entry.id,
				entry.title,
				[entry.body, entry.why ?? ""].filter((part) => part !== "").join("\n"),
				[composeEntryExtra(entry), mediaText.get(`entry:${entry.id}`) ?? ""]
					.filter((part) => part !== "")
					.join(" "),
			);
		}

		const tasks = db
			.prepare(
				"SELECT t.id, t.title, t.notes, p.name AS project_name FROM tasks t LEFT JOIN projects p ON p.id = t.project_id",
			)
			.all() as unknown as {
			id: string;
			title: string;
			notes: string;
			project_name: string | null;
		}[];
		for (const task of tasks) {
			add(
				"task",
				task.id,
				task.title,
				task.notes,
				[task.project_name ?? "", mediaText.get(`task:${task.id}`) ?? ""]
					.filter((part) => part !== "")
					.join(" "),
			);
		}

		const courses = db
			.prepare("SELECT id, code, title, instructor FROM courses")
			.all() as unknown as { id: string; code: string; title: string; instructor: string | null }[];
		for (const course of courses) {
			add("course", course.id, course.title, "", [course.code, course.instructor ?? ""].join(" ").trim());
		}

		const assessments = db
			.prepare("SELECT id, title, kind, notes FROM assessments")
			.all() as unknown as { id: string; title: string; kind: string; notes: string | null }[];
		for (const assessment of assessments) {
			add("assessment", assessment.id, assessment.title, assessment.notes ?? "", assessment.kind);
		}

		const readings = db
			.prepare("SELECT id, title, source, pages FROM readings")
			.all() as unknown as { id: string; title: string; source: string | null; pages: string | null }[];
		for (const reading of readings) {
			add("reading", reading.id, reading.title, [reading.source ?? "", reading.pages ?? ""].join(" ").trim(), "");
		}

		const lectures = db
			.prepare("SELECT id, topic, on_date FROM lectures")
			.all() as unknown as { id: string; topic: string | null; on_date: string }[];
		for (const lecture of lectures) {
			add("lecture", lecture.id, lecture.topic ?? "", "", lecture.on_date);
		}

		// Course material (segment 23, L5): each parsed segment is its own
		// row — the material's title is the indexed title, the segment's text
		// the body, and anchor + label + language make "page 42" findable.
		for (const segment of materialSegmentRows()) {
			addMaterialSegmentRow(add, segment);
		}

		// Re-derive the FTS structures from the freshly written content table.
		db.exec("INSERT INTO search_fts (search_fts) VALUES ('rebuild')");
		return rows;
	});
}

/**
 * ONE-SHOT REPAIR OF PRE-22 ROWS (segment 22.2).
 *
 * A database written before the search form existed holds raw text in
 * `search_index`, so its FTS postings carry harakat and presentation forms
 * and those rows are unfindable by their bare spelling. `rebuildSearchIndex`
 * re-projects every row through the normalizer; this runs it ONCE per open
 * database (the local DB is new, the host's is not).
 *
 * WHY HERE AND NOT A MIGRATION: `migrations.ts` and the routes belong to
 * segments 23/25 and 15, and this segment owns no startup hook
 * (`src/instrumentation.ts` is 11/12's). The repair therefore lives on the
 * read path, behind a WeakSet keyed by the database handle — so it is one
 * full-index probe per process per database, and a `resetWaffleDbForTest()`
 * re-arms it. The probe is a scan of the projection (not of the source
 * tables): cheap, and idempotent because the normalizer is.
 */
const searchFormChecked = new WeakSet<object>();

function hasPreSearchFormRows(): boolean {
	const rows = waffleDb()
		.prepare("SELECT title, body, extra FROM search_index")
		.all() as unknown as { title: string | null; body: string | null; extra: string | null }[];
	for (const row of rows) {
		for (const value of [row.title, row.body, row.extra]) {
			if (value !== null && searchForm(value) !== value) return true;
		}
	}
	return false;
}

/** Run the one-shot repair if this database has pre-search-form rows. */
export function ensureSearchFormIndex(): void {
	const db = waffleDb();
	if (searchFormChecked.has(db)) return;
	searchFormChecked.add(db);
	if (hasPreSearchFormRows()) rebuildSearchIndex();
}

export interface SearchKeywordOptions {
	types?: IndexOwnerType[];
	limit?: number;
}

/**
 * Keyword search over the one index. Returns raw `bm25` scores — lower is
 * better, matching SQLite's convention; the caller ranks/fuses.
 */
export function searchKeyword(
	q: string,
	opts: SearchKeywordOptions = {},
): Array<{ ownerType: IndexOwnerType; ownerId: string; score: number }> {
	ensureSearchFormIndex();

	// FTS5 syntax is not user input: keep only words (letters, numbers,
	// combining marks) and quote each as a phrase. A query of only
	// punctuation matches nothing rather than throwing.
	const terms = searchForm(q).match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
	if (terms.length === 0) return [];
	const match = terms.map((term) => `"${term}"`).join(" ");

	const limit = Math.max(1, Math.min(Math.trunc(opts.limit ?? DEFAULT_SEARCH_LIMIT), MAX_SEARCH_LIMIT));
	const params: (string | number)[] = [match];
	let sql =
		"SELECT si.owner_type AS owner_type, si.owner_id AS owner_id, bm25(search_fts, 4.0, 1.0, 2.0) AS score " +
		"FROM search_fts JOIN search_index si ON si.rowid = search_fts.rowid WHERE search_fts MATCH ?";
	if (opts.types !== undefined && opts.types.length > 0) {
		sql += ` AND si.owner_type IN (${opts.types.map(() => "?").join(", ")})`;
		params.push(...opts.types);
	}
	sql += " ORDER BY score LIMIT ?";
	params.push(limit);

	const rows = waffleDb().prepare(sql).all(...params) as unknown as {
		owner_type: string;
		owner_id: string;
		score: number;
	}[];
	return rows.map((row) => ({
		ownerType: row.owner_type as IndexOwnerType,
		ownerId: row.owner_id,
		score: row.score,
	}));
}
