/**
 * Segment 15 · task 15.2 — fusion, semantic search and the search route.
 *
 * The embedding provider is a STUBBED fetch answering a deterministic unit
 * vector, so this file exercises the real stored BLOBs, the real cosine and
 * the real RRF without a network call. A controlled vector is written for
 * the "memory" entry so the test proves the design's promise — describing a
 * thing finds it even when no keyword overlaps; with no embedding key the
 * same search degrades to keyword.
 *
 * Pinned: RRF is deterministic and deduped, the recency boost is small and
 * bounded, a missing model degrades to keyword (no error), the route groups
 * tasks/entries/academic with stable ids, and academic rows carry the course
 * they navigate through.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-search-merge-test-"));
process.env.LH_DATA_DIR = DATA_DIR;
process.env.LH_AUTH_FILE = path.join(DATA_DIR, "auth.json");
process.env.WAFFLE_ML_NO_AUTOTICK = "1";
process.env.OPENAI_API_KEY = "sk-test-search-merge";

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { createEntry } = await import("../src/server/waffle/entries.ts");
const { createTask } = await import("../src/server/waffle/tasks.ts");
const { createTerm, createCourse, createAssessment } = await import(
	"../src/server/waffle/academic.ts"
);
const { resetEmbeddingCacheForTest } = await import("../src/server/waffle/embeddings.ts");
const { EMBED_DIM } = await import("../src/server/waffle/ml/cloud-embed.ts");

const EMBED_MODEL = "text-embedding-3-small";

/** Deterministic unit vector for a text (the stub "model"). */
function fakeEmbedVector(text: string, dim: number): number[] {
	const clean = text.replace(/^(query|passage):\s*/, "");
	const raw: number[] = [];
	for (let slot = 0; slot < dim; slot += 1) raw.push(0);
	for (let index = 0; index < clean.length; index += 1) {
		raw[(clean.charCodeAt(index) * 31 + index) % dim] = (raw[(clean.charCodeAt(index) * 31 + index) % dim] ?? 0) + 1;
	}
	const anySet: boolean = raw.some((value) => value !== 0);
	if (!anySet) raw[0] = 1;
	const norm = Math.sqrt(raw.reduce((sum, value) => sum + value * value, 0)) || 1;
	return raw.map((value) => value / norm);
}

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
	const body = JSON.parse(String(init?.body ?? "{}")) as { input?: string[] };
	const data = (body.input ?? []).map((text) => ({ embedding: fakeEmbedVector(text, EMBED_DIM) }));
	return new Response(JSON.stringify({ data }), { status: 200 });
}) as typeof fetch;
const { searchAll, groupSearchResults } = await import("../src/server/waffle/search.ts");
const {
	ownerKey,
	recencyWeight,
	reciprocalRankFusion,
} = await import("../src/core/waffle/fusion.ts");
const { GET } = await import("../app/api/waffle/search/route.ts");

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
	fs.rmSync(SETTINGS_FILE, { force: true });
	fs.rmSync(process.env.LH_AUTH_FILE!, { force: true });
	process.env.OPENAI_API_KEY = "sk-test-search-merge";
	writeSettings({ version: 1, waffle: { embedding: { provider: "openai", model: EMBED_MODEL } } });
	resetEmbeddingCacheForTest();
}

beforeEach(() => {
	freshDb();
});

after(() => {
	globalThis.fetch = realFetch;
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function makeEntry(text: string, key: string): string {
	return createEntry({ text, idempotencyKey: key }).entry.id;
}

/** Write an exact vector, as if the model had embedded this owner. */
function putVector(ownerType: "entry" | "task", ownerId: string, text: string): void {
	const floats = new Float32Array(fakeEmbedVector(text, EMBED_DIM));
	const bytes = Buffer.from(floats.buffer, floats.byteOffset, floats.byteLength);
	waffleDb()
		.prepare(
			"INSERT INTO embeddings (owner_type, owner_id, model, dim, vec, text_hash, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner_type, owner_id, model) DO UPDATE SET dim = excluded.dim, vec = excluded.vec, text_hash = excluded.text_hash, updated_at = excluded.updated_at",
		)
		.run(ownerType, ownerId, EMBED_MODEL, EMBED_DIM, bytes, `controlled-${ownerId}`, new Date().toISOString());
	resetEmbeddingCacheForTest();
}

function idsFrom(hits: { ownerId: string }[]): string[] {
	return hits.map((hit) => hit.ownerId);
}

describe("reciprocalRankFusion", () => {
	it("fuses two ranked lists deterministically, deduped by owner", () => {
		const keyword = [
			{ ownerType: "entry" as const, ownerId: "b", score: -1 },
			{ ownerType: "entry" as const, ownerId: "a", score: -2 },
		];
		const semantic = [
			{ ownerType: "entry" as const, ownerId: "a", score: 0.9 },
			{ ownerType: "entry" as const, ownerId: "c", score: 0.8 },
		];

		const first = reciprocalRankFusion([keyword, semantic]);
		assert.deepEqual(
			first.map((hit) => hit.ownerId),
			["a", "b", "c"],
			"a appears in both lists and wins",
		);
		assert.equal(first.length, 3, "deduped by owner");
		assert.equal(first[0]?.keywordRank, 2);
		assert.equal(first[0]?.semanticRank, 1);
		assert.ok(
			Math.abs((first[0]?.score ?? 0) - (1 / 62 + 1 / 61)) < 1e-12,
			"RRF score is the sum of both contributions",
		);

		const second = reciprocalRankFusion([keyword, semantic]);
		assert.deepEqual(second, first, "same input, same order");
		assert.equal(ownerKey("task", "t-1"), "task:t-1");
	});

	it("keeps the recency boost small and breaks a rank tie in its favour", () => {
		const older = { ownerType: "entry" as const, ownerId: "older", score: -1 };
		const newer = { ownerType: "entry" as const, ownerId: "newer", score: -1 };
		const recency = new Map([["entry:newer", 1]]);

		const fused = reciprocalRankFusion([[older, newer]], { recency });
		assert.deepEqual(
			fused.map((hit) => hit.ownerId),
			["newer", "older"],
		);
		assert.ok((fused[0]?.score ?? 0) - (fused[1]?.score ?? 0) <= 0.005 + 1e-12);

		const now = new Date("2026-11-01T02:00:00.000Z");
		assert.equal(recencyWeight(now.toISOString(), now), 1);
		assert.equal(recencyWeight(null, now), 0);
		assert.equal(recencyWeight("not a date", now), 0);
		const fifteenDaysAgo = new Date(Date.now() - 15 * 86_400_000).toISOString();
		assert.ok(Math.abs(recencyWeight(fifteenDaysAgo, new Date()) - 0.5) < 0.01);
	});
});

describe("meaning mode", () => {
	it("finds the memory by description even though no keyword overlaps", async () => {
		const memory = makeEntry("the quiet café with the good croissant", "memory-1");
		const query = "a peaceful morning bakery";
		putVector("entry", memory, query);

		const keyword = await searchAll(query, "keyword");
		assert.deepEqual(keyword.results, [], "no shared words — keyword finds nothing");

		const meaningful = await searchAll(query, "meaning");
		assert.equal(meaningful.semanticAvailable, true);
		assert.deepEqual(idsFrom(meaningful.results), [memory]);
		assert.ok((meaningful.results[0]?.score ?? 0) > 0.99, "cosine ≈ 1");

		const merged = await searchAll(query, "merged");
		assert.deepEqual(idsFrom(merged.results), [memory], "merged keeps the meaning hit");
	});

	it("merges both lists and groups the result by owner type", async () => {
		const keywordHit = makeEntry("croissant notes", "merge-1");
		const meaningHit = makeEntry("the calm cafe", "merge-2");
		putVector("entry", meaningHit, "croissant");

		const merged = await searchAll("croissant", "merged");
		const ids = idsFrom(merged.results);
		assert.ok(ids.includes(keywordHit), "keyword hit present");
		assert.ok(ids.includes(meaningHit), "meaning hit present");

		const grouped = groupSearchResults(merged);
		assert.deepEqual(idsFrom(grouped.entries).sort(), [keywordHit, meaningHit].sort());
		assert.deepEqual(grouped.tasks, []);
		assert.deepEqual(grouped.academic, []);
	});

	it("returns the same order twice for the same query (deterministic)", async () => {
		makeEntry("first croissant", "det-1");
		makeEntry("second croissant", "det-2");
		const first = await searchAll("croissant", "merged");
		const second = await searchAll("croissant", "merged");
		assert.deepEqual(idsFrom(second.results), idsFrom(first.results));
	});
});

describe("missing model", () => {
	it("degrades merged search to keyword results, without an error", async () => {
		const entryId = makeEntry("quiet café notes", "missing-1");
		delete process.env.OPENAI_API_KEY;
		try {
			const merged = await searchAll("quiet", "merged");
			assert.deepEqual(idsFrom(merged.results), [entryId]);
			assert.equal(merged.semanticAvailable, false);

			const meaning = await searchAll("quiet", "meaning");
			assert.deepEqual(idsFrom(meaning.results), [entryId], "meaning falls back to keyword");
			assert.equal(meaning.semanticAvailable, false);

			const viaRoute = await GET(new Request("http://localhost/api/waffle/search?q=quiet&mode=meaning"));
			const body = (await viaRoute.json()) as { semanticAvailable: boolean; entries: { ownerId: string }[] };
			assert.equal(body.semanticAvailable, false);
			assert.deepEqual(idsFrom(body.entries), [entryId]);
		} finally {
			process.env.OPENAI_API_KEY = "sk-test-search-merge";
		}
	});
});

describe("academic results", () => {
	it("carries the course an assessment navigates through", async () => {
		const term = createTerm({ name: "Semester 1" });
		const course = createCourse({ termId: term.id, code: "CS101", title: "Distributed Systems" });
		createAssessment({ courseId: course.id, title: "Midterm essay", kind: "exam" });

		const results = await searchAll("midterm", "merged");
		const academic = groupSearchResults(results).academic;
		const assessment = academic.find((hit) => hit.ownerType === "assessment");
		assert.ok(assessment !== undefined, "the assessment is in the academic group");
		assert.equal(assessment.courseId, course.id);

		const byCode = await searchAll("CS101", "keyword");
		const courseHit = groupSearchResults(byCode).academic.find((hit) => hit.ownerType === "course");
		assert.ok(courseHit !== undefined, "the course is findable by its code");
		assert.equal(courseHit.courseId, course.id, "a course navigates to itself");
	});
});

describe("GET /api/waffle/search", () => {
	it("returns grouped results with stable ids", async () => {
		const task = createTask({ title: "dentist appointment" });
		const entry = makeEntry("dentist receipt", "route-1");

		const response = await GET(
			new Request("http://localhost/api/waffle/search?q=dentist&mode=keyword&limit=10"),
		);
		assert.equal(response.status, 200);
		const body = (await response.json()) as {
			mode: string;
			semanticAvailable: boolean;
			tasks: { id: string; ownerId: string }[];
			entries: { id: string; ownerId: string }[];
			academic: unknown[];
		};
		assert.equal(body.mode, "keyword");
		assert.equal(typeof body.semanticAvailable, "boolean");
		assert.deepEqual(body.tasks.map((hit) => hit.ownerId), [task.id]);
		assert.deepEqual(body.entries.map((hit) => hit.ownerId), [entry]);
		assert.deepEqual(body.tasks[0]?.id, `task:${task.id}`);
		assert.deepEqual(body.academic, []);
	});

	it("rejects an unknown mode and a bad limit", async () => {
		const badMode = await GET(
			new Request("http://localhost/api/waffle/search?q=x&mode=psychic"),
		);
		assert.equal(badMode.status, 400);

		const badLimit = await GET(new Request("http://localhost/api/waffle/search?q=x&limit=0"));
		assert.equal(badLimit.status, 400);
	});

	it("returns empty groups for an empty query", async () => {
		const response = await GET(new Request("http://localhost/api/waffle/search"));
		assert.equal(response.status, 200);
		const body = (await response.json()) as {
			tasks: unknown[];
			entries: unknown[];
			academic: unknown[];
		};
		assert.deepEqual(body.tasks, []);
		assert.deepEqual(body.entries, []);
		assert.deepEqual(body.academic, []);
	});
});
