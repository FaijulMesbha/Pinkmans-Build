/**
 * WAFFLE SERVER — search (segment 15, plan 15.1/15.2, design §8.7).
 *
 * ONE box, three modes:
 *   keyword — FTS5 bm25 over the one `search_index`/`search_fts` pair that
 *             segment 05 maintains (entries, tasks and academic titles).
 *             1–2 character queries take the design §7.3 substring fallback
 *             (`LIKE '%q%'`), because FTS5 tokenises those away.
 *   meaning — cosine over segment 08's stored cloud-embedding vectors; a missing
 *             model degrades to the keyword list, never an error.
 *   merged  — reciprocal-rank fusion (k = 60) of the two lists, deduped by
 *             owner, plus a small recency boost (see core/fusion.ts).
 *
 * FILTERS ARE SQL where the owner table has the column: `kind:` narrows to
 * entries, `project:`/`due:` to tasks, `tag:` to entries and tasks. The
 * semantic list is filtered the same way before fusion, so the two lists
 * always describe the same candidate set.
 *
 * SNIPPETS are built in JS — never `snippet()` and never HTML: the client
 * highlights, the server returns plain text. The text comes from the SOURCE
 * tables (segment 22, language addendum L1): `search_index` now holds the
 * search form of every row, so quoting it would show Arabic without its
 * harakat. When the match exists only in the projection (an OCR transcript
 * lives in `extra`, and a tag name in an entry's extra), the folded text is
 * the honest fallback — same words, no diacritics to lose.
 *
 * The route composes `searchAll` + `groupSearchResults`; all SQL lives here.
 */

import type { MaterialLanguage, MaterialSearchHit, OwnerType } from "../../core/waffle/types.ts";
import {
	recencyWeight,
	reciprocalRankFusion,
	ownerKey,
	type RankedHit,
	type SearchMode,
	type SearchResults,
	type WaffleSearchHit,
} from "../../core/waffle/fusion.ts";
import {
	isShortQuery,
	parseQuery,
	queryDisplayText,
	queryPlainText,
	queryUnits,
	type QueryFilters,
} from "../../core/waffle/query.ts";
import { normalizeForSearch } from "../../core/waffle/normalize.ts";
import { waffleDb } from "./db.ts";
import { searchSemantic } from "./embeddings.ts";
import { ensureSearchFormIndex } from "./search-index.ts";
import { embeddingConfigured } from "./ml/cloud-embed.ts";

/** The shared result contracts live in core; re-exported so app routes can
 *  take them from the one server barrel. */
export type { SearchMode, SearchResults, WaffleSearchHit } from "../../core/waffle/fusion.ts";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
/** Each ranking hands at most this many rows to the fusion. */
const CANDIDATE_LIMIT = 50;
/** Material segments can flood a keyword list (one 300-page book is
 *  thousands of rows), so the keyword query asks for more and folds them
 *  into one hit per material (segment 23, L5). */
const MATERIAL_CANDIDATE_LIMIT = 150;
/** Task 23.6: at most this many segment hits per material reach the result. */
const MATERIAL_HITS_PER_MATERIAL = 3;
const SNIPPET_CHARS = 140;

export interface SearchAllOptions {
	limit?: number;
	/** The clock for the recency boost and relative `due:<7d` bounds. */
	now?: Date;
}

interface IndexedRow {
	owner_type: string;
	owner_id: string;
	/** The search form, as the index holds it (never shown). */
	title: string | null;
	body: string | null;
	extra: string | null;
	/** The words as the owner wrote them, from the source table. */
	display_title: string | null;
	display_text: string | null;
	score: number;
	due_at: string | null;
	course_id: string | null;
	at: string | null;
	kind: string | null;
	/** The owning material of a `material_segment` row (segment 23). */
	material_id: string | null;
	anchor: string | null;
	label: string | null;
	language: MaterialLanguage | null;
}

/**
 * The per-owner metadata every path needs for display, recency and
 * navigation. Correlated subqueries are fine here: the row count is capped
 * at a few dozen and SQLite answers them from the primary-key index.
 */
const META_COLUMNS = `
	(CASE si.owner_type
		WHEN 'task' THEN (SELECT due_at FROM tasks WHERE id = si.owner_id)
		WHEN 'assessment' THEN (SELECT due_at FROM assessments WHERE id = si.owner_id)
		WHEN 'reading' THEN (SELECT due_at FROM readings WHERE id = si.owner_id)
	END) AS due_at,
	(CASE si.owner_type
		WHEN 'course' THEN si.owner_id
		WHEN 'assessment' THEN (SELECT course_id FROM assessments WHERE id = si.owner_id)
		WHEN 'reading' THEN (SELECT course_id FROM readings WHERE id = si.owner_id)
		WHEN 'lecture' THEN (SELECT course_id FROM lectures WHERE id = si.owner_id)
		WHEN 'material_segment' THEN (
			SELECT m.course_id FROM materials m JOIN material_segments s ON s.material_id = m.id
			WHERE s.id = si.owner_id
		)
	END) AS course_id,
	(CASE si.owner_type
		WHEN 'entry' THEN (SELECT updated_at FROM entries WHERE id = si.owner_id)
		WHEN 'task' THEN (SELECT updated_at FROM tasks WHERE id = si.owner_id)
		WHEN 'course' THEN (SELECT created_at FROM courses WHERE id = si.owner_id)
		WHEN 'assessment' THEN (SELECT updated_at FROM assessments WHERE id = si.owner_id)
		WHEN 'reading' THEN (SELECT due_at FROM readings WHERE id = si.owner_id)
		WHEN 'lecture' THEN (SELECT on_date FROM lectures WHERE id = si.owner_id)
		WHEN 'material_segment' THEN (
			SELECT m.updated_at FROM materials m JOIN material_segments s ON s.material_id = m.id
			WHERE s.id = si.owner_id
		)
	END) AS at,
	(CASE si.owner_type
		WHEN 'entry' THEN (SELECT kind FROM entries WHERE id = si.owner_id)
		WHEN 'task' THEN (
			SELECT CASE WHEN completed_at IS NOT NULL THEN 'done' ELSE 'open' END
			FROM tasks WHERE id = si.owner_id
		)
		WHEN 'course' THEN (SELECT code FROM courses WHERE id = si.owner_id)
		WHEN 'assessment' THEN (SELECT kind FROM assessments WHERE id = si.owner_id)
		WHEN 'reading' THEN (SELECT status FROM readings WHERE id = si.owner_id)
		WHEN 'lecture' THEN 'lecture'
		WHEN 'material_segment' THEN (
			SELECT m.kind FROM materials m JOIN material_segments s ON s.material_id = m.id
			WHERE s.id = si.owner_id
		)
	END) AS kind,
	(CASE si.owner_type
		WHEN 'material_segment' THEN (
			SELECT m.id FROM materials m JOIN material_segments s ON s.material_id = m.id
			WHERE s.id = si.owner_id
		)
	END) AS material_id,
	(CASE si.owner_type
		WHEN 'material_segment' THEN (SELECT anchor FROM material_segments WHERE id = si.owner_id)
	END) AS anchor,
	(CASE si.owner_type
		WHEN 'material_segment' THEN (SELECT label FROM material_segments WHERE id = si.owner_id)
	END) AS label,
	(CASE si.owner_type
		WHEN 'material_segment' THEN (
			SELECT m.language FROM materials m JOIN material_segments s ON s.material_id = m.id
			WHERE s.id = si.owner_id
		)
	END) AS language`;

/**
 * The READER'S text of every owner type (segment 22, L1). `search_index`
 * stores the search form, so display text is read from the source tables —
 * the same tables the writers index from. `char(10)` is the newline the
 * writers join with (entry body + why, assessment notes + kind).
 */
const DISPLAY_COLUMNS = `
	(CASE si.owner_type
		WHEN 'entry' THEN (SELECT title FROM entries WHERE id = si.owner_id)
		WHEN 'task' THEN (SELECT title FROM tasks WHERE id = si.owner_id)
		WHEN 'course' THEN (SELECT title FROM courses WHERE id = si.owner_id)
		WHEN 'assessment' THEN (SELECT title FROM assessments WHERE id = si.owner_id)
		WHEN 'reading' THEN (SELECT title FROM readings WHERE id = si.owner_id)
		WHEN 'lecture' THEN (SELECT topic FROM lectures WHERE id = si.owner_id)
		WHEN 'material_segment' THEN (
			SELECT m.title FROM materials m JOIN material_segments s ON s.material_id = m.id
			WHERE s.id = si.owner_id
		)
	END) AS display_title,
	(CASE si.owner_type
		WHEN 'entry' THEN (
			SELECT CASE WHEN why IS NULL OR why = '' THEN body ELSE body || char(10) || why END
			FROM entries WHERE id = si.owner_id
		)
		WHEN 'task' THEN (SELECT notes FROM tasks WHERE id = si.owner_id)
		WHEN 'course' THEN (
			SELECT code || ' ' || COALESCE(instructor, '') FROM courses WHERE id = si.owner_id
		)
		WHEN 'assessment' THEN (
			SELECT CASE WHEN notes IS NULL OR notes = '' THEN kind ELSE notes || char(10) || kind END
			FROM assessments WHERE id = si.owner_id
		)
		WHEN 'reading' THEN (
			SELECT COALESCE(source, '') || ' ' || COALESCE(pages, '') FROM readings WHERE id = si.owner_id
		)
		WHEN 'lecture' THEN (SELECT on_date FROM lectures WHERE id = si.owner_id)
		WHEN 'material_segment' THEN (SELECT text FROM material_segments WHERE id = si.owner_id)
	END) AS display_text`;

/** Escape `%`, `_` and the escape character itself for `LIKE … ESCAPE '\'`. */
function likePattern(text: string): string {
	return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

interface FilterSql {
	clauses: string[];
	params: string[];
}

/** The SQL half of query filters, shared by both keyword paths. */
function filterSql(filters: QueryFilters): FilterSql {
	const clauses: string[] = [];
	const params: string[] = [];

	if (filters.kind !== undefined) {
		clauses.push(
			"si.owner_type = 'entry' AND EXISTS (SELECT 1 FROM entries e WHERE e.id = si.owner_id AND e.kind = ?)",
		);
		params.push(filters.kind);
	}
	if (filters.project !== undefined) {
		clauses.push(
			"si.owner_type = 'task' AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = si.owner_id AND t.project_id IN (SELECT id FROM projects WHERE id = ? OR lower(name) = lower(?)))",
		);
		params.push(filters.project, filters.project);
	}
	if (filters.tag !== undefined) {
		clauses.push(
			"((" +
				"si.owner_type = 'entry' AND EXISTS (SELECT 1 FROM entry_tags et JOIN tags tg ON tg.id = et.tag_id WHERE et.entry_id = si.owner_id AND (tg.id = ? OR lower(tg.name) = lower(?)))" +
				") OR (" +
				"si.owner_type = 'task' AND EXISTS (SELECT 1 FROM task_tags tt JOIN tags tg ON tg.id = tt.tag_id WHERE tt.task_id = si.owner_id AND (tg.id = ? OR lower(tg.name) = lower(?)))" +
				"))",
		);
		params.push(filters.tag, filters.tag, filters.tag, filters.tag);
	}
	if (filters.dueBefore !== undefined) {
		clauses.push(
			"si.owner_type = 'task' AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = si.owner_id AND t.due_at IS NOT NULL AND t.due_at < ?)",
		);
		params.push(filters.dueBefore);
	}
	if (filters.dueAfter !== undefined) {
		clauses.push(
			"si.owner_type = 'task' AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = si.owner_id AND t.due_at IS NOT NULL AND t.due_at >= ?)",
		);
		params.push(filters.dueAfter);
	}

	return { clauses, params };
}

const ALL_OWNER_TYPES: readonly OwnerType[] = [
	"entry",
	"task",
	"course",
	"assessment",
	"reading",
	"lecture",
];

/**
 * The owner types a filtered search may return. `kind:` and `project:` are
 * entry-only and task-only respectively, so combining them honestly returns
 * nothing rather than silently dropping one of the two.
 */
function allowedTypes(filters: QueryFilters): OwnerType[] | null {
	if (
		filters.kind === undefined &&
		filters.tag === undefined &&
		filters.project === undefined &&
		filters.dueBefore === undefined &&
		filters.dueAfter === undefined
	) {
		return null;
	}
	let allowed = new Set<OwnerType>(ALL_OWNER_TYPES);
	const restrict = (types: readonly OwnerType[]) => {
		allowed = new Set([...allowed].filter((type) => types.includes(type)));
	};
	if (filters.kind !== undefined) restrict(["entry"]);
	if (filters.project !== undefined) restrict(["task"]);
	if (filters.dueBefore !== undefined || filters.dueAfter !== undefined) restrict(["task"]);
	if (filters.tag !== undefined) restrict(["entry", "task"]);
	return [...allowed];
}

/** True when an embedding provider, model and key are configured. */
function semanticReady(): boolean {
	return embeddingConfigured();
}

/**
 * The display index of the earliest occurrence of `needle`, comparing both
 * sides in the SEARCH FORM but addressing the DISPLAY string.
 *
 * `search_index` holds the fold, the reader sees the harakat: a bare query
 * word ("القرآن") must locate a vocalised body ("الْقُرْآنُ") so the snippet
 * can be cut from the words as typed. Folding per code point keeps a map
 * from each folded character back to its display offset, and the match is
 * found in that folded projection.
 */
function foldedMatchIndex(text: string, needle: string): number {
	const term = normalizeForSearch(needle).toLowerCase();
	if (term === "") return -1;

	const folded: string[] = [];
	/** For each folded character, its offset in `text`. */
	const offsets: number[] = [];
	let at = 0;
	for (const char of text) {
		const piece = normalizeForSearch(char).toLowerCase();
		for (const foldedChar of piece) {
			folded.push(foldedChar);
			offsets.push(at);
		}
		at += char.length;
	}
	const found = folded.join("").indexOf(term);
	return found === -1 ? -1 : (offsets[found] ?? text.length);
}

/** Does any needle occur in `text` (search form compared)? */
function hasNeedle(text: string, needles: readonly string[]): boolean {
	return needles.some((needle) => foldedMatchIndex(text, needle) !== -1);
}

/**
 * A plain-text excerpt around the first matching needle. HTML-free; the
 * client does the highlighting. Returns "" when the row has no body text
 * (a title-only hit) rather than inventing an excerpt.
 */
export function makeSnippet(source: string, needles: readonly string[], max = SNIPPET_CHARS): string {
	const text = source.replace(/\s+/gu, " ").trim();
	if (text === "") return "";
	if (text.length <= max) return text;

	let at = -1;
	for (const needle of needles) {
		const found = foldedMatchIndex(text, needle);
		if (found !== -1 && (at === -1 || found < at)) at = found;
	}

	const start = at <= 40 ? 0 : at - 40;
	const end = Math.min(text.length, start + max);
	const body = text.slice(start, end).trim();
	return `${start > 0 ? "…" : ""}${body}${end < text.length ? "…" : ""}`;
}

/**
 * The text the reader sees, for the snippet: the source table's stored words
 * when they contain the match, otherwise the folded projection (an OCR
 * transcript or a tag name only exists in the latter — segment 07 keeps it
 * in `extra`, and segment 22 must not drop it from snippets).
 */
function snippetSource(row: IndexedRow, needles: readonly string[]): string {
	const display = (row.display_text ?? "").trim();
	if (display !== "" && hasNeedle(display, needles)) return display;
	return [row.body ?? "", row.extra ?? ""].filter((part) => part !== "").join("\n");
}

function rowToHit(row: IndexedRow, needles: readonly string[], score: number): WaffleSearchHit {
	const ownerType = row.owner_type as OwnerType;
	const body = snippetSource(row, needles);
	return {
		ownerType,
		ownerId: row.owner_id,
		id: ownerKey(ownerType, row.owner_id),
		// The stored title, as typed — `search_index.title` is the search form.
		title: row.display_title ?? row.title ?? "",
		snippet: makeSnippet(body, needles),
		score,
		kind: row.kind ?? null,
		updatedAt: row.at ?? null,
		...(row.due_at === null ? {} : { dueAt: row.due_at }),
		...(row.course_id === null ? {} : { courseId: row.course_id }),
	};
}

/** Keyword rows in FTS rank order (title hits first, then bm25). */
function keywordRows(text: string, filters: QueryFilters, limit: number): IndexedRow[] {
	if (isShortQuery(text)) return likeRows(queryPlainText(text), filters, limit);

	const units = queryUnits(text);
	if (units.length === 0) return [];
	const match = units.map((unit) => `"${unit.term.replace(/"/gu, '""')}"`).join(" AND ");
	const first = units[0]?.term ?? "";
	const titlePattern = likePattern(first.toLowerCase());
	const filter = filterSql(filters);

	const sql =
		"SELECT si.owner_type AS owner_type, si.owner_id AS owner_id, si.title AS title, si.body AS body, si.extra AS extra, " +
		"bm25(search_fts, 4.0, 1.0, 2.0) AS score, " +
		META_COLUMNS +
		", " +
		DISPLAY_COLUMNS +
		" FROM search_fts JOIN search_index si ON si.rowid = search_fts.rowid" +
		" WHERE search_fts MATCH ?" +
		filter.clauses.map((clause) => ` AND ${clause}`).join("") +
		" ORDER BY (CASE WHEN lower(si.title) LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END), score" +
		" LIMIT ?";

	return waffleDb()
		.prepare(sql)
		.all(match, ...filter.params, titlePattern, limit) as unknown as IndexedRow[];
}

/** The design §7.3 substring fallback for a 1–2 character query. */
function likeRows(text: string, filters: QueryFilters, limit: number): IndexedRow[] {
	const pattern = likePattern(text);
	const filter = filterSql(filters);

	const sql =
		"SELECT si.owner_type AS owner_type, si.owner_id AS owner_id, si.title AS title, si.body AS body, si.extra AS extra, " +
		"0 AS score, " +
		META_COLUMNS +
		", " +
		DISPLAY_COLUMNS +
		" FROM search_index si" +
		" WHERE (si.title LIKE ? ESCAPE '\\' OR si.body LIKE ? ESCAPE '\\' OR si.extra LIKE ? ESCAPE '\\')" +
		filter.clauses.map((clause) => ` AND ${clause}`).join("") +
		" ORDER BY (CASE WHEN si.title LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END), si.owner_type, si.owner_id" +
		" LIMIT ?";

	return waffleDb()
		.prepare(sql)
		.all(pattern, pattern, pattern, ...filter.params, pattern, limit) as unknown as IndexedRow[];
}

/** One material segment row (never a drawer hit — materials group below). */
function isMaterialRow(row: IndexedRow): boolean {
	return row.owner_type === "material_segment";
}

/** bm25 rows in FTS rank order, as fusion's rank input. Material segments
 *  stay out: they are grouped per material, not ranked as owners. */
function rankedFromRows(rows: readonly IndexedRow[]): RankedHit[] {
	return rows
		.filter((row) => !isMaterialRow(row))
		.map((row) => ({
			ownerType: row.owner_type as OwnerType,
			ownerId: row.owner_id,
			score: -row.score,
		}));
}

/**
 * Fold the keyword path's material-segment rows into ONE hit per material
 * (segment 23, tasks 23.4/23.6): the best bm25 segment supplies the anchor,
 * label and snippet, at most three hits per material, and `matchCount` is
 * how many matched. A 300-page book therefore never floods the results.
 */
function groupMaterialHits(rows: readonly IndexedRow[], needles: readonly string[]): MaterialSearchHit[] {
	const byMaterial = new Map<string, IndexedRow[]>();
	for (const row of rows) {
		if (!isMaterialRow(row) || row.material_id === null) continue;
		const list = byMaterial.get(row.material_id);
		if (list === undefined) byMaterial.set(row.material_id, [row]);
		else if (list.length < MATERIAL_HITS_PER_MATERIAL) list.push(row);
	}
	const hits: MaterialSearchHit[] = [];
	for (const [materialId, list] of byMaterial) {
		const best = list[0];
		if (best === undefined) continue;
		hits.push({
			id: `material_segment:${materialId}`,
			materialId,
			materialTitle: best.display_title ?? best.title ?? "",
			courseId: best.course_id,
			kind: best.kind ?? "book",
			language: best.language,
			anchor: best.anchor ?? "",
			label: best.label ?? "",
			snippet: makeSnippet(snippetSource(best, needles), needles),
			score: -best.score,
			matchCount: list.length,
			updatedAt: best.at,
		});
	}
	hits.sort((a, b) => b.score - a.score || a.materialId.localeCompare(b.materialId));
	return hits;
}

/** Does one owner still match every filter? (The semantic list's SQL half.) */
function passesFilters(ownerType: OwnerType, ownerId: string, filters: QueryFilters): boolean {
	const filter = filterSql(filters);
	if (filter.clauses.length === 0) return true;
	const sql =
		"SELECT 1 AS ok FROM search_index si WHERE si.owner_type = ? AND si.owner_id = ?" +
		filter.clauses.map((clause) => ` AND ${clause}`).join("") +
		" LIMIT 1";
	return waffleDb().prepare(sql).get(ownerType, ownerId, ...filter.params) !== undefined;
}

async function semanticRanked(text: string, filters: QueryFilters): Promise<RankedHit[]> {
	if (!semanticReady()) return [];
	const types = allowedTypes(filters);
	if (types !== null && types.length === 0) return [];
	const rows = await searchSemantic(text, {
		...(types === null ? {} : { types }),
		limit: CANDIDATE_LIMIT,
	});
	return rows
		.filter((row) => passesFilters(row.ownerType, row.ownerId, filters))
		.map((row) => ({ ownerType: row.ownerType, ownerId: row.ownerId, score: row.score }));
}

/** Load the display row for a set of owners. */
function hydrate(hits: readonly { ownerType: OwnerType; ownerId: string }[]): Map<string, IndexedRow> {
	const unique = new Map<string, { ownerType: OwnerType; ownerId: string }>();
	for (const hit of hits) unique.set(ownerKey(hit.ownerType, hit.ownerId), hit);
	const pairs = [...unique.values()].slice(0, 100);
	if (pairs.length === 0) return new Map();

	const where = pairs.map(() => "(si.owner_type = ? AND si.owner_id = ?)").join(" OR ");
	const params = pairs.flatMap((pair) => [pair.ownerType, pair.ownerId]);
	const rows = waffleDb()
		.prepare(
			"SELECT si.owner_type AS owner_type, si.owner_id AS owner_id, si.title AS title, si.body AS body, si.extra AS extra, 0 AS score, " +
				META_COLUMNS +
				", " +
				DISPLAY_COLUMNS +
				` FROM search_index si WHERE ${where}`,
		)
		.all(...params) as unknown as IndexedRow[];

	const byKey = new Map<string, IndexedRow>();
	for (const row of rows) byKey.set(ownerKey(row.owner_type as OwnerType, row.owner_id), row);
	return byKey;
}

function clampLimit(limit: number | undefined): number {
	return Math.max(1, Math.min(Math.trunc(limit ?? DEFAULT_LIMIT), MAX_LIMIT));
}

/**
 * Search everything. `keyword` and `meaning` return their own ranking;
 * `merged` (the default) fuses the two. A missing embedding model is not an
 * error: the result says `semanticAvailable: false` and meaning/merged return
 * the keyword list.
 */
export async function searchAll(
	q: string,
	mode: SearchMode,
	opts: SearchAllOptions = {},
): Promise<MaterialSearchResults> {
	// The one-shot pre-search-form repair (segment 22.2). `searchKeyword` does
	// it for its own callers; every read that goes through this module passes
	// here first, so the host's old rows are fixed exactly once.
	ensureSearchFormIndex();

	const now = opts.now ?? new Date();
	const limit = clampLimit(opts.limit);
	const parsed = parseQuery(q, now);
	const units = queryUnits(parsed.text);
	const needles = units.map((unit) => unit.term);
	const semanticAvailable = semanticReady();

	if (units.length === 0) {
		return { results: [], materials: [], mode, semanticAvailable };
	}

	// Without an embedding model "meaning" is the keyword list: the user still
	// sees results, and `semanticAvailable: false` explains why they are lexical.
	if (mode === "keyword" || (mode === "meaning" && !semanticAvailable)) {
		// Fetch enough for the per-material fold, then keep `limit` drawers.
		const rows = keywordRows(parsed.text, parsed.filters, MATERIAL_CANDIDATE_LIMIT);
		const results = rows
			.filter((row) => !isMaterialRow(row))
			.slice(0, limit)
			.map((row) => rowToHit(row, needles, -row.score));
		return {
			results,
			materials: groupMaterialHits(rows, needles),
			mode,
			semanticAvailable,
		};
	}

	// The meaning path embeds the words as typed: stored passages are display
	// text, so the user's harakat belong in this embedding (segment 22).
	const plain = queryDisplayText(parsed.text);
	const semantic = await semanticRanked(plain, parsed.filters);

	if (mode === "meaning") {
		const byKey = hydrate(semantic);
		const results: WaffleSearchHit[] = [];
		for (const hit of semantic.slice(0, limit)) {
			const row = byKey.get(ownerKey(hit.ownerType, hit.ownerId));
			if (row === undefined) continue;
			results.push(rowToHit(row, needles, hit.score));
		}
		return { results, materials: [], mode, semanticAvailable };
	}

	// Keyword rows serve two paths: the drawer ranking (segment rows
	// excluded) and the material fold (segment rows only).
	const keywordRowsAll = keywordRows(parsed.text, parsed.filters, MATERIAL_CANDIDATE_LIMIT);
	const keyword = rankedFromRows(keywordRowsAll);
	const byKey = hydrate([...keyword, ...semantic]);
	const recency = new Map<string, number>();
	for (const [key, row] of byKey) recency.set(key, recencyWeight(row.at, now));
	const fused = reciprocalRankFusion([keyword, semantic], { recency });

	const results: WaffleSearchHit[] = [];
	for (const hit of fused.slice(0, limit)) {
		const row = byKey.get(ownerKey(hit.ownerType, hit.ownerId));
		if (row === undefined) continue;
		results.push(rowToHit(row, needles, hit.score));
	}
	return {
		results,
		materials: groupMaterialHits(keywordRowsAll, needles),
		mode,
		semanticAvailable,
	};
}

/** `searchAll`'s result plus the material fold (segment 23). Materials are
 *  their own shape, so a segment never masquerades as a drawer owner. */
export interface MaterialSearchResults extends SearchResults {
	materials: MaterialSearchHit[];
}

/** The route's grouping: Tasks / Entries / Academic / Materials. */
export interface GroupedSearchResults {
	mode: SearchMode;
	semanticAvailable: boolean;
	tasks: WaffleSearchHit[];
	entries: WaffleSearchHit[];
	academic: WaffleSearchHit[];
	materials: MaterialSearchHit[];
}

export function groupSearchResults(
	results: SearchResults & { materials?: MaterialSearchHit[] },
): GroupedSearchResults {
	const tasks: WaffleSearchHit[] = [];
	const entries: WaffleSearchHit[] = [];
	const academic: WaffleSearchHit[] = [];
	for (const hit of results.results) {
		if (hit.ownerType === "task") tasks.push(hit);
		else if (hit.ownerType === "entry") entries.push(hit);
		else academic.push(hit);
	}
	return {
		mode: results.mode,
		semanticAvailable: results.semanticAvailable,
		tasks,
		entries,
		academic,
		materials: results.materials ?? [],
	};
}
