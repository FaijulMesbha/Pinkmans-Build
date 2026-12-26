/**
 * Segment 08 · task 08.2 — embeddings (cloud wave, 2026-11).
 *
 * The provider is a STUBBED global fetch: a deterministic unit vector per
 * prefix-stripped text, so this file exercises the real provider config, the
 * real SQLite row, the real cosine and the real cache without a network
 * call. What is pinned: 384 floats stored as a Float32 BLOB, the unchanged-
 * hash skip, nearest-first ranking, the type filter/limit, the preallocated
 * vector buffer, the OFF degradation to [], the capture-time queue hook
 * (design §8.1) and the paged reindex.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-embeddings-test-"));
process.env.LH_DATA_DIR = DATA_DIR;
process.env.LH_AUTH_FILE = path.join(DATA_DIR, "auth.json");
process.env.WAFFLE_ML_NO_AUTOTICK = "1";

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { createEntry } = await import("../src/server/waffle/entries.ts");
const { createTask } = await import("../src/server/waffle/tasks.ts");
const {
	embedOwner,
	embeddingCacheStats,
	reindexEmbeddings,
	resetEmbeddingCacheForTest,
	searchSemantic,
} = await import("../src/server/waffle/embeddings.ts");
const { EMBED_DIM } = await import("../src/server/waffle/ml/cloud-embed.ts");
const { clearMlJobsForTest, countMlJobs, getMlJob, queuedMlJobIds } = await import(
	"../src/server/waffle/ml/queue.ts"
);
const { enqueueMlJob, runMlQueueOnce } = await import("../src/server/waffle/ml/jobs.ts");

const MODEL = "text-embedding-3-small";
const LARGE = "text-embedding-3-large";

/** Deterministic unit vector for a text (the stub "model"). */
function embedVector(text: string, dim: number): number[] {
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

interface FetchCall {
	url: string;
	init: RequestInit | undefined;
}

let calls: FetchCall[] = [];

const realFetch = globalThis.fetch;

/** Stub fetch: only the embeddings endpoint, answering `dim` floats. */
function stubFetch(dim: number): void {
	calls = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		calls.push({ url: String(input), init });
		const body = JSON.parse(String(init?.body ?? "{}")) as { input?: string[] };
		const data = (body.input ?? []).map((text) => ({ embedding: embedVector(text, dim) }));
		return new Response(JSON.stringify({ data }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	}) as typeof fetch;
}

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
	fs.rmSync(SETTINGS_FILE, { force: true });
	fs.rmSync(process.env.LH_AUTH_FILE!, { force: true });
	resetEmbeddingCacheForTest();
	clearMlJobsForTest();
	stubFetch(EMBED_DIM);
	// A key in env (the seam reads it env-first).
	process.env.OPENAI_API_KEY = "sk-test-embeddings";
	writeSettings({ version: 1, waffle: { embedding: { provider: "openai", model: MODEL } } });
}

beforeEach(() => {
	freshDb();
});

after(() => {
	globalThis.fetch = realFetch;
	delete process.env.OPENAI_API_KEY;
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function makeEntry(text: string, key: string): string {
	return createEntry({ text, idempotencyKey: key }).entry.id;
}

function embeddingRow(ownerType: string, ownerId: string): {
	model: string;
	dim: number;
	bytes: number;
	text_hash: string;
	updated_at: string;
} | undefined {
	return waffleDb()
		.prepare(
			"SELECT model, dim, length(vec) AS bytes, text_hash, updated_at FROM embeddings WHERE owner_type = ? AND owner_id = ?",
		)
		.get(ownerType, ownerId) as
		| { model: string; dim: number; bytes: number; text_hash: string; updated_at: string }
		| undefined;
}

describe("embedOwner (cloud)", () => {
	it("posts to {base}/embeddings with dimensions 384 and stores 384 floats", async () => {
		const id = makeEntry("distributed systems lecture notes", "embed-1");
		await embedOwner("entry", id);

		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.url, "https://api.openai.com/v1/embeddings");
		const headers = calls[0]?.init?.headers as Record<string, string>;
		assert.equal(headers.authorization, "Bearer sk-test-embeddings");
		const body = JSON.parse(String(calls[0]?.init?.body)) as {
			model: string;
			dimensions?: number;
			input: string[];
		};
		assert.equal(body.model, MODEL);
		assert.equal(body.dimensions, EMBED_DIM, "text-embedding-3-* is asked for 384");
		assert.deepEqual(body.input, ["passage: distributed systems lecture notes"]);

		const row = embeddingRow("entry", id);
		assert.ok(row !== undefined);
		assert.equal(row.model, MODEL, "rows are keyed by the configured model id");
		assert.equal(row.dim, 384);
		assert.equal(row.bytes, 384 * 4);
		assert.equal(row.text_hash.length, 64);
	});

	it("skips the call when the text hash is unchanged", async () => {
		const id = makeEntry("unchanged text stays cheap", "embed-2");
		await embedOwner("entry", id);
		const first = embeddingRow("entry", id);
		assert.ok(first !== undefined);

		await new Promise((resolve) => setTimeout(resolve, 20));
		await embedOwner("entry", id);
		const second = embeddingRow("entry", id);
		assert.ok(second !== undefined);
		assert.equal(calls.length, 1, "no second call");
		assert.equal(second.updated_at, first.updated_at, "no second write");

		const count = waffleDb()
			.prepare("SELECT COUNT(*) AS n FROM embeddings WHERE owner_type = 'entry' AND owner_id = ?")
			.get(id) as { n: number };
		assert.equal(count.n, 1);
	});

	it("re-embeds when the owner's text changes", async () => {
		const { updateEntry } = await import("../src/server/waffle/entries.ts");
		const id = makeEntry("first wording", "embed-3");
		await embedOwner("entry", id);
		const first = embeddingRow("entry", id);
		assert.ok(first !== undefined);

		updateEntry(id, { body: "a completely different body" });
		await embedOwner("entry", id);
		const second = embeddingRow("entry", id);
		assert.ok(second !== undefined);
		assert.notEqual(second.text_hash, first.text_hash);
	});

	it("switching the model makes the old rows invisible without DDL", async () => {
		const id = makeEntry("a note the old model embedded", "embed-switch");
		await embedOwner("entry", id);
		assert.equal((await searchSemantic("a note the old model embedded")).length, 1);

		writeSettings({ version: 1, waffle: { embedding: { provider: "openai", model: LARGE } } });
		resetEmbeddingCacheForTest();
		assert.deepEqual(await searchSemantic("a note the old model embedded"), [], "old-model rows are not read");

		// Re-indexing under the new model writes a second, visible row.
		await embedOwner("entry", id);
		const models = waffleDb()
			.prepare("SELECT model FROM embeddings WHERE owner_id = ? ORDER BY model")
			.all(id) as unknown as { model: string }[];
		assert.deepEqual(models.map((row) => row.model), [LARGE, MODEL]);
		assert.equal((await searchSemantic("a note the old model embedded"))[0]?.ownerId, id);
	});
});

describe("searchSemantic", () => {
	it("ranks the nearest vector first with a cosine score", async () => {
		const quantum = makeEntry("quantum entanglement notes", "search-1");
		const cooking = makeEntry("sourdough starter feeding schedule", "search-2");
		const budgets = makeEntry("monthly budget spreadsheet", "search-3");
		await embedOwner("entry", quantum);
		await embedOwner("entry", cooking);
		await embedOwner("entry", budgets);

		const results = await searchSemantic("quantum entanglement notes");
		assert.ok(results.length >= 3);
		assert.equal(results[0]?.ownerType, "entry");
		assert.equal(results[0]?.ownerId, quantum);
		assert.ok(results[0]!.score > 0.99, `expected cosine ≈ 1, got ${results[0]!.score}`);
		assert.ok(results[1]!.score < 0.8);
	});

	it("filters by owner type and honours the limit", async () => {
		const a = makeEntry("alpha bravo charlie", "filter-1");
		const b = makeEntry("alpha bravo delta", "filter-2");
		await embedOwner("entry", a);
		await embedOwner("entry", b);

		const all = await searchSemantic("alpha bravo charlie", { limit: 1 });
		assert.equal(all.length, 1);
		assert.equal(all[0]?.ownerId, a);

		const none = await searchSemantic("alpha bravo", { types: ["task"] });
		assert.deepEqual(none, []);
	});

	it("returns [] when no embedding key is configured — without a network call", async () => {
		const id = makeEntry("semantic without a key", "missing-1");
		await embedOwner("entry", id);
		delete process.env.OPENAI_API_KEY;
		const before = calls.length;

		const results = await searchSemantic("semantic without a key");
		assert.deepEqual(results, []);
		assert.equal(calls.length, before, "no call was made");
	});

	it("computes cosine in one preallocated buffer that refreshes only on write", async () => {
		for (let index = 0; index < 3; index += 1) {
			const id = makeEntry(`preallocated entry number ${index}`, `buffer-${index}`);
			await embedOwner("entry", id);
		}

		await searchSemantic("preallocated entry number 0");
		const first = embeddingCacheStats();
		assert.ok(first.vectors >= 3);
		assert.ok(first.capacity >= first.vectors);
		assert.equal(first.dim, 384);
		const loadsAfterFirst = first.loads;

		await searchSemantic("preallocated entry number 1");
		const second = embeddingCacheStats();
		assert.equal(second.loads, loadsAfterFirst, "a read reuses the loaded buffer");
		assert.equal(second.capacity, first.capacity);

		const extra = makeEntry("preallocated entry number 3", "buffer-3");
		await embedOwner("entry", extra);
		await searchSemantic("preallocated entry number 3");
		const third = embeddingCacheStats();
		assert.equal(third.loads, loadsAfterFirst + 1, "a write refreshes the cache");
		assert.equal(third.capacity, first.capacity, "no reallocation for one more row");
		assert.ok(third.vectors >= 4);
	});
});

describe("the capture hook (design §8.1, authorised 05→08 exception)", () => {
	it("a capture queues its embedding — and the task's when actionable", () => {
		clearMlJobsForTest();
		const result = createEntry({ text: "buy milk tomorrow", idempotencyKey: "hook-1" });
		assert.ok(result.task !== null, "actionable capture creates a task");
		const queued = queuedMlJobIds().map((id) => getMlJob(id));
		assert.equal(queued.length, 2);
		assert.deepEqual(
			queued.map((job) => job?.kind),
			["embed", "embed"],
		);
		assert.deepEqual(
			new Set(queued.map((job) => job?.ownerId)),
			new Set([result.entry.id, result.task.id]),
		);
	});

	it("a plain capture still has a searchable vector after one queue run", async () => {
		clearMlJobsForTest();
		const created = createEntry({ text: "the mitochondria is the powerhouse", idempotencyKey: "hook-2" });
		assert.equal(await runMlQueueOnce(new Date("2026-11-01T02:00:00.000Z")), 1);
		assert.ok(embeddingRow("entry", created.entry.id) !== undefined);
		const results = await searchSemantic("the mitochondria is the powerhouse");
		assert.equal(results[0]?.ownerId, created.entry.id);
	});
});

describe("reindexEmbeddings", () => {
	it("enqueues one job per entry and task in pages and returns the count", () => {
		clearMlJobsForTest();
		const a = makeEntry("reindex one", "reindex-1");
		const b = makeEntry("reindex two", "reindex-2");
		// An explicit task owner that the capture did not create.
		const task = createTask({ title: "reindex task" });
		clearMlJobsForTest();

		const count = reindexEmbeddings();
		assert.equal(count, 3);
		assert.equal(countMlJobs("queued"), 3);
		const owners = queuedMlJobIds().map((id) => getMlJob(id));
		assert.deepEqual(
			new Set(owners.map((job) => `${job?.ownerType}:${job?.ownerId}`)),
			new Set([`entry:${a}`, `entry:${b}`, `task:${task.id}`]),
		);
	});

	it("the queued jobs actually embed everything they name", async () => {
		clearMlJobsForTest();
		makeEntry("backfilled entry", "reindex-run-1");
		clearMlJobsForTest();
		assert.equal(reindexEmbeddings(), 1);
		assert.equal(await runMlQueueOnce(new Date("2026-11-01T02:00:00.000Z")), 1);
		assert.equal(
			(waffleDb().prepare("SELECT COUNT(*) AS n FROM embeddings").get() as { n: number }).n,
			1,
		);
	});
});

describe("a wrong vector width", () => {
	it("throws a clear error and the job fails cleanly (no row, attempts consumed)", async () => {
		stubFetch(1536);
		clearMlJobsForTest();
		const created = createEntry({ text: "a note for a mismatched model", idempotencyKey: "dim-1" });
		clearMlJobsForTest();
		const jobId = enqueueMlJob({ kind: "embed", ownerType: "entry", ownerId: created.entry.id });

		await assert.rejects(
			() => embedOwner("entry", created.entry.id),
			/returned 1536 dims, expected 384/,
		);
		assert.equal(embeddingRow("entry", created.entry.id), undefined, "nothing was stored");

		await runMlQueueOnce(new Date("2026-11-01T02:00:00.000Z"));
		const job = getMlJob(jobId);
		assert.equal(job?.state, "queued", "the queue retries");
		assert.equal(job?.attempts, 1);
		assert.match(job?.lastError ?? "", /1536 dims, expected 384/);

		// The attempts exhaust honestly instead of spinning forever.
		await runMlQueueOnce(new Date("2026-11-01T02:01:00.000Z"));
		await runMlQueueOnce(new Date("2026-11-01T02:02:00.000Z"));
		assert.equal(getMlJob(jobId)?.state, "failed");
	});
});

describe("the default provider rule", () => {
	it("falls back to the cheap slot's provider ONLY when it is allowlisted", async () => {
		const { resolveEmbeddingChoice, embeddingConfigured } = await import(
			"../src/server/waffle/ml/cloud-embed.ts"
		);
		const choose = (provider: string) => {
			writeSettings({ version: 1, models: { cheap: { model: { provider, id: "whatever" } } } });
			return resolveEmbeddingChoice({});
		};

		// Not embedding providers (google/deepseek/zai are not allowlisted).
		for (const provider of ["google", "deepseek", "zai", "anthropic"]) {
			assert.equal(choose(provider), null, provider);
		}
		assert.deepEqual(choose("openai"), { provider: "openai", model: MODEL });

		// The key gate sits outside the choice: no key means embeddings OFF.
		delete process.env.OPENAI_API_KEY;
		assert.equal(embeddingConfigured(), false);
		assert.deepEqual(await searchSemantic("anything"), []);
	});

	it("an explicit model id wins; a non-allowlisted provider stays OFF", async () => {
		const { resolveEmbeddingChoice } = await import("../src/server/waffle/ml/cloud-embed.ts");
		assert.deepEqual(resolveEmbeddingChoice({ provider: "mistral", model: "mistral-embed" }), {
			provider: "mistral",
			model: "mistral-embed",
		});
		assert.equal(resolveEmbeddingChoice({ provider: "zai", model: "anything" }), null);
	});
});
