/**
 * SEMANTIC SEARCH (segment 08, plan 08.2, design §7.2 `embeddings`, §10.4).
 *
 * One row per (owner, model): `dim`, a Float32 `vec` BLOB, and the hash of
 * the text it was built from. `embedOwner` recomputes only when the hash
 * changed; `searchSemantic` embeds the query with the e5 `query: ` prefix
 * and compares it to the stored `passage: ` vectors with a brute-force
 * cosine — 10k × 384 ≈ 3 ms (design §10.4), so no extension and no index.
 *
 * ONE MODEL CALL PATH: every vector comes from a cloud embeddings provider
 * (`embedViaCloud` in `ml/cloud-embed.ts`). No configuration (no provider,
 * model or key) is not an error: `searchSemantic` returns [] and keyword
 * search is unaffected (plan 08.2: "never throw into a UI path"). Rows are
 * keyed by the CONFIGURED model id, so switching models makes the old rows
 * invisible without touching DDL.
 *
 * VECTOR CACHE (design §10.4): vectors load once per process into a
 * PREALLOCATED Float32Array (growth doubles; the buffer is reused), with a
 * per-row norm array so the inner cosine loop is a single multiply-add. A
 * write bumps a generation counter, so the next search reloads — "refresh
 * on write" without keeping a second source of truth.
 *
 * The cache lives on globalThis for the same reason the DB handle does:
 * Next compiles each route as its own module entry.
 */

import { createHash } from "node:crypto";
import type { OwnerType } from "../../core/waffle/types.ts";
import { waffleDb } from "./db.ts";
import { enqueueMlJob } from "./ml/queue.ts";
import { EMBED_DIM, embedViaCloud, resolveEmbedding } from "./ml/cloud-embed.ts";

/** The model id every row is keyed by — the CONFIGURED model, or "" when
 *  embeddings are off (then no row is ever written or read). */
function currentModel(): string {
	return resolveEmbedding()?.model ?? "";
}

/** ~512 tokens at the usual ~4 chars/token. */
export const MAX_EMBED_CHARS = 2000;

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 200;

interface EmbeddingCache {
	buffer: Float32Array;
	norms: Float32Array;
	capacity: number;
	count: number;
	dim: number;
	ownerTypes: OwnerType[];
	ownerIds: string[];
	/** Bumped by every write; a load at an older generation is stale. */
	generation: number;
	loadedGeneration: number;
	loads: number;
}

interface CacheGlobal {
	__lhWaffleEmbeddings?: EmbeddingCache;
}

const globalForEmbeddings = globalThis as typeof globalThis & CacheGlobal;

function cache(): EmbeddingCache {
	const existing = globalForEmbeddings.__lhWaffleEmbeddings;
	if (existing !== undefined) return existing;
	const created: EmbeddingCache = {
		buffer: new Float32Array(0),
		norms: new Float32Array(0),
		capacity: 0,
		count: 0,
		dim: EMBED_DIM,
		ownerTypes: [],
		ownerIds: [],
		generation: 0,
		loadedGeneration: -1,
		loads: 0,
	};
	globalForEmbeddings.__lhWaffleEmbeddings = created;
	return created;
}

function invalidateCache(): void {
	const current = cache();
	current.generation += 1;
}

/** Tests reset the DB; the vector cache must not outlive it. */
export function resetEmbeddingCacheForTest(): void {
	globalForEmbeddings.__lhWaffleEmbeddings = undefined;
}

/** Diagnostics for the preallocation test (plan 08.2). */
export function embeddingCacheStats(): {
	vectors: number;
	capacity: number;
	loads: number;
	dim: number;
} {
	const current = cache();
	return {
		vectors: current.count,
		capacity: current.capacity,
		loads: current.loads,
		dim: current.dim,
	};
}

function nfc(text: string): string {
	return text.normalize("NFC");
}

/** Title + body + why for entries, title + notes for tasks (plan 08.2). */
function ownerText(ownerType: OwnerType, ownerId: string): string | null {
	const db = waffleDb();
	if (ownerType === "entry") {
		const row = db
			.prepare("SELECT title, body, why FROM entries WHERE id = ?")
			.get(ownerId) as { title: string; body: string; why: string | null } | undefined;
		if (row === undefined) return null;
		return [row.title, row.body, row.why ?? ""]
			.filter((part) => part !== "")
			.join("\n")
			.slice(0, MAX_EMBED_CHARS);
	}
	if (ownerType === "task") {
		const row = db.prepare("SELECT title, notes FROM tasks WHERE id = ?").get(ownerId) as
			| { title: string; notes: string }
			| undefined;
		if (row === undefined) return null;
		return [row.title, row.notes].filter((part) => part !== "").join("\n").slice(0, MAX_EMBED_CHARS);
	}
	return null;
}

/** Stable content hash; the model id is in the PK but the hash stays exact. */
function textHash(model: string, text: string): string {
	return createHash("sha256").update(`${model}\n${text}`, "utf8").digest("hex");
}

function storedHash(ownerType: OwnerType, ownerId: string, model: string): string | null {
	const row = waffleDb()
		.prepare("SELECT text_hash FROM embeddings WHERE owner_type = ? AND owner_id = ? AND model = ?")
		.get(ownerType, ownerId, model) as { text_hash: string } | undefined;
	return row?.text_hash ?? null;
}

function storeVector(
	ownerType: OwnerType,
	ownerId: string,
	model: string,
	dim: number,
	vec: Float32Array,
	hash: string,
): void {
	const floats = vec.length === dim ? vec : vec.subarray(0, dim);
	const bytes = Buffer.from(floats.buffer, floats.byteOffset, floats.byteLength);
	waffleDb()
		.prepare(
			"INSERT INTO embeddings (owner_type, owner_id, model, dim, vec, text_hash, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner_type, owner_id, model) DO UPDATE SET dim = excluded.dim, vec = excluded.vec, text_hash = excluded.text_hash, updated_at = excluded.updated_at",
		)
		.run(ownerType, ownerId, model, dim, bytes, hash, new Date().toISOString());
	invalidateCache();
}

function toFloat32(value: unknown, dim: number): Float32Array {
	if (!Array.isArray(value) || value.length !== dim) {
		throw new Error(`embedding vector must have ${dim} floats`);
	}
	const out = new Float32Array(dim);
	for (let index = 0; index < dim; index += 1) {
		const item = value[index];
		if (typeof item !== "number" || !Number.isFinite(item)) {
			throw new Error("embedding vector contains a non-finite value");
		}
		out[index] = item;
	}
	return out;
}

/**
 * Embed (or re-embed) one entry/task. Skips the call when the text hash is
 * unchanged and returns quietly when embeddings are off; anything else
 * (provider down, wrong width) throws, so the queue can retry and the caller
 * can decide to swallow it — the capture route keeps the save either way.
 */
export async function embedOwner(ownerType: OwnerType, ownerId: string): Promise<void> {
	const text = ownerText(ownerType, ownerId);
	if (text === null) return;
	const config = resolveEmbedding();
	if (config === null) return;
	const hash = textHash(config.model, text);
	if (storedHash(ownerType, ownerId, config.model) === hash) return;

	const vectors = await embedViaCloud([`passage: ${text}`], config);
	const vector = vectors[0];
	if (vector === undefined) throw new Error("embeddings call returned no vector");
	storeVector(ownerType, ownerId, config.model, vector.length, toFloat32(vector, vector.length), hash);
}

interface CachedRow {
	owner_type: string;
	owner_id: string;
	dim: number;
	vec: Uint8Array;
}

/** Load every stored vector into the shared, preallocated buffer. */
function loadCache(): EmbeddingCache {
	const current = cache();
	if (current.loadedGeneration === current.generation) return current;

	const rows = waffleDb()
		.prepare(
			"SELECT owner_type, owner_id, dim, vec FROM embeddings WHERE model = ? ORDER BY owner_type ASC, owner_id ASC",
		)
		.all(currentModel()) as unknown as CachedRow[];

	const usable = rows.filter((row) => row.dim === EMBED_DIM);
	if (usable.length > current.capacity) {
		let capacity = current.capacity === 0 ? Math.max(64, usable.length) : current.capacity;
		while (capacity < usable.length) capacity *= 2;
		current.buffer = new Float32Array(capacity * EMBED_DIM);
		current.norms = new Float32Array(capacity);
		current.capacity = capacity;
	}

	current.dim = EMBED_DIM;
	current.ownerTypes = usable.map((row) => row.owner_type as OwnerType);
	current.ownerIds = usable.map((row) => row.owner_id);

	for (let index = 0; index < usable.length; index += 1) {
		const row = usable[index]!;
		const offset = index * EMBED_DIM;
		const bytes = row.vec;
		// A BufferView's byteOffset is not guaranteed to be 4-aligned, and a
		// Float32Array view requires it; copy in that (rare) case.
		const floats =
			bytes.byteOffset % 4 === 0
				? new Float32Array(bytes.buffer, bytes.byteOffset, EMBED_DIM)
				: new Float32Array(new Uint8Array(bytes).buffer, 0, EMBED_DIM);
		let sum = 0;
		for (let axis = 0; axis < EMBED_DIM; axis += 1) {
			const value = floats[axis] ?? 0;
			current.buffer[offset + axis] = value;
			sum += value * value;
		}
		current.norms[index] = Math.sqrt(sum);
	}

	current.count = usable.length;
	current.loadedGeneration = current.generation;
	current.loads += 1;
	return current;
}

/**
 * Nearest stored vectors to `q` (cosine, highest first). Returns [] when
 * no embedding provider is available — never throws into a UI path.
 */
export async function searchSemantic(
	q: string,
	opts: { types?: OwnerType[]; limit?: number } = {},
): Promise<Array<{ ownerType: OwnerType; ownerId: string; score: number }>> {
	const text = nfc(q).trim();
	if (text === "") return [];
	// No provider/model/key configured means "no semantic results", not an
	// exception (plan 08.2).
	const config = resolveEmbedding();
	if (config === null) return [];

	let queryVector: Float32Array;
	try {
		const vectors = await embedViaCloud([`query: ${text}`], config);
		const vector = vectors[0];
		if (vector === undefined || vector.length !== EMBED_DIM) return [];
		queryVector = toFloat32(vector, EMBED_DIM);
	} catch {
		// Provider hiccup: semantic search degrades to no results; the caller
		// still has keyword search.
		return [];
	}

	const current = loadCache();
	if (current.count === 0) return [];

	const limit = Math.max(1, Math.min(Math.trunc(opts.limit ?? DEFAULT_LIMIT), MAX_LIMIT));
	const typeFilter =
		opts.types === undefined || opts.types.length === 0 ? null : new Set<OwnerType>(opts.types);

	let queryNorm = 0;
	for (let axis = 0; axis < EMBED_DIM; axis += 1) {
		const value = queryVector[axis] ?? 0;
		queryNorm += value * value;
	}
	queryNorm = Math.sqrt(queryNorm) || 1;

	const scored: Array<{ ownerType: OwnerType; ownerId: string; score: number }> = [];
	for (let index = 0; index < current.count; index += 1) {
		const ownerType = current.ownerTypes[index]!;
		if (typeFilter !== null && !typeFilter.has(ownerType)) continue;
		const offset = index * EMBED_DIM;
		let dot = 0;
		for (let axis = 0; axis < EMBED_DIM; axis += 1) {
			dot += (queryVector[axis] ?? 0) * (current.buffer[offset + axis] ?? 0);
		}
		const norm = current.norms[index] ?? 1;
		scored.push({
			ownerType,
			ownerId: current.ownerIds[index]!,
			score: dot / (queryNorm * (norm || 1)),
		});
	}

	scored.sort(
		(a, b) =>
			b.score - a.score ||
			a.ownerType.localeCompare(b.ownerType) ||
			a.ownerId.localeCompare(b.ownerId),
	);
	return scored.slice(0, limit);
}

/**
 * Queue an embedding job for every entry and task, paged by id (plan 08.4:
 * "enqueue embeddings for every entry/task in pages; return the count").
 * The jobs themselves are drained by `runMlQueueOnce`, so this stays cheap
 * even for a 10k-row library.
 */
export function reindexEmbeddings(): number {
	const db = waffleDb();
	const pageSize = 200;
	let count = 0;

	for (const table of ["entries", "tasks"] as const) {
		let cursor = "";
		for (;;) {
			const rows = db
				.prepare(`SELECT id FROM ${table} WHERE id > ? ORDER BY id ASC LIMIT ?`)
				.all(cursor, pageSize) as unknown as { id: string }[];
			if (rows.length === 0) break;
			for (const row of rows) {
				enqueueMlJob({
					kind: "embed",
					ownerType: table === "entries" ? "entry" : "task",
					ownerId: row.id,
				});
				count += 1;
			}
			cursor = rows[rows.length - 1]!.id;
		}
	}

	return count;
}
