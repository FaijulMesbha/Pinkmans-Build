/**
 * Segment 15 · task 15.1 — the query parser and keyword search.
 *
 * The data-dir seam is evaluated at module load, so LH_DATA_DIR is set
 * before the first import that binds paths; every test starts from an empty
 * database. The embedding model is absent on purpose here: keyword search
 * must not need it.
 *
 * Pinned: the design §8.7 operators (kind/tag/project/due/before/after,
 * quoted phrases, unknown key:value as text), the 1–2 character `LIKE`
 * fallback, filters narrowing in SQL, title-first ordering, and the
 * acceptance that a Bangla transcript is findable by typing the Bangla word.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-search-test-"));
process.env.LH_DATA_DIR = DATA_DIR;
process.env.WAFFLE_ML_NO_AUTOTICK = "1";

const { PATHS } = await import("../config.ts");
const { resetWaffleDbForTest } = await import("../src/server/waffle/db.ts");
const { createEntry, updateEntry } = await import("../src/server/waffle/entries.ts");
const { createTask } = await import("../src/server/waffle/tasks.ts");
const { createProject } = await import("../src/server/waffle/projects.ts");
const { createLabel } = await import("../src/server/waffle/labels.ts");
const { addMedia, applyMediaOcrResult, applyMediaTranscript } = await import(
	"../src/server/waffle/media.ts"
);
const { searchAll } = await import("../src/server/waffle/search.ts");
const { parseQuery, queryUnits, isShortQuery, queryPlainText } = await import(
	"../src/core/waffle/query.ts"
);

/** Sun 1 Nov 2026, 10:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T02:00:00.000Z");
const DAY_MS = 86_400_000;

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

function makeEntry(text: string, key: string, chip?: "note" | "preference"): string {
	return createEntry({ text, idempotencyKey: key, ...(chip === undefined ? {} : { chip }) }).entry.id;
}

function idsFrom(hits: { ownerId: string }[]): string[] {
	return hits.map((hit) => hit.ownerId);
}

describe("parseQuery", () => {
	it("parses every operator and keeps quoted phrases quoted", () => {
		const parsed = parseQuery(
			'kind:note tag:travel project:"Deep Work" due:<7d "quiet café" foo:bar',
			NOW,
		);

		assert.deepEqual(parsed.filters, {
			kind: "note",
			tag: "travel",
			project: "Deep Work",
			dueBefore: new Date(NOW.getTime() + 7 * DAY_MS).toISOString(),
		});
		assert.equal(parsed.text, '"quiet café" foo:bar', "unknown key:value is text");
	});

	it("resolves absolute date operators at local midnight (UTC+8)", () => {
		assert.equal(
			parseQuery("due:>2026-11-01", NOW).filters.dueAfter,
			"2026-11-01T16:00:00.000Z",
			"after Nov 1 means from local Nov 2",
		);
		assert.equal(
			parseQuery("before:2026-11-05", NOW).filters.dueBefore,
			"2026-11-04T16:00:00.000Z",
		);
		assert.equal(
			parseQuery("after:2026-11-05", NOW).filters.dueAfter,
			"2026-11-05T16:00:00.000Z",
		);
		assert.equal(
			parseQuery("due:<2026-11-05", NOW).filters.dueBefore,
			"2026-11-04T16:00:00.000Z",
		);
	});

	it("treats a malformed operator as text, never an error", () => {
		const parsed = parseQuery("due:soon kind:", NOW);
		assert.deepEqual(parsed.filters, {});
		assert.equal(parsed.text, "due:soon kind:");
	});

	it("splits free words and quoted phrases into FTS units", () => {
		assert.deepEqual(queryUnits('"good croissant" café'), [
			{ term: "good croissant", phrase: true },
			{ term: "café", phrase: false },
		]);
		assert.equal(queryPlainText('"good croissant" café'), "good croissant café");
		assert.equal(queryUnits("— ?!").length, 0, "punctuation-only text has no units");
	});

	it("flags only a 1–2 character query for the substring fallback", () => {
		assert.equal(isShortQuery("hi"), true);
		assert.equal(isShortQuery("w"), true);
		assert.equal(isShortQuery("hip"), false);
		assert.equal(isShortQuery(""), false);
	});
});

describe("searchAll keyword", () => {
	it("finds an entry by an OCR word from its photo", async () => {
		const entryId = makeEntry("photo from the desk", "ocr-1");
		const media = addMedia("entry", entryId, {
			bytes: Uint8Array.from([1, 2, 3]),
			mime: "image/png",
			filename: "whiteboard.png",
		});
		applyMediaOcrResult(media.id, { state: "done", text: "quarterly roadmap whiteboard" });

		const results = await searchAll("roadmap", "keyword");
		assert.deepEqual(idsFrom(results.results), [entryId]);
		assert.equal(results.results[0]?.ownerType, "entry");
		assert.match(results.results[0]?.snippet ?? "", /roadmap/u, "snippet quotes the OCR text");
	});

	it("finds a transcribed voice note by typing the Bangla word", async () => {
		const entryId = makeEntry("voice note", "bangla-1");
		const media = addMedia("entry", entryId, {
			bytes: Uint8Array.from([1, 2, 3, 4]),
			mime: "audio/wav",
			filename: "note.wav",
		});
		applyMediaTranscript(media.id, "আজকের সকালটা খুব শান্ত ছিল", 3000);

		const results = await searchAll("শান্ত", "keyword");
		assert.deepEqual(idsFrom(results.results), [entryId], "Bangla survives into FTS");
	});

	it("falls back to a substring match for a 2-character query", async () => {
		const entryId = makeEntry("within the machine", "short-1");

		// "within" is one FTS token, so only the LIKE fallback can match "hi".
		const results = await searchAll("hi", "keyword");
		assert.deepEqual(idsFrom(results.results), [entryId]);
		assert.equal((await searchAll("wi", "keyword")).results.length, 1);
	});

	it("puts a title hit before a body hit", async () => {
		const titleHit = makeEntry("croissant notes", "rank-1");
		const bodyHit = makeEntry("bakery log", "rank-2");
		updateEntry(bodyHit, { body: "the croissant was good, the croissant was warm" });

		const results = await searchAll("croissant", "keyword");
		assert.equal(results.results[0]?.ownerId, titleHit);
		assert.equal(results.results[1]?.ownerId, bodyHit);
	});

	it("honours a quoted phrase as a phrase", async () => {
		const entryId = makeEntry("the quiet cafe with the good croissant", "phrase-1");
		makeEntry("good weather and a quiet street", "phrase-2");

		const found = await searchAll('"good croissant"', "keyword");
		assert.deepEqual(idsFrom(found.results), [entryId]);

		const missing = await searchAll('"good quiet"', "keyword");
		assert.deepEqual(missing.results, [], "the words exist but not adjacently");
	});

	it("keeps an unknown key:value as searchable text", async () => {
		const entryId = makeEntry("ratio 16:9 crop", "unknown-1");
		const results = await searchAll("ratio:16", "keyword");
		assert.deepEqual(idsFrom(results.results), [entryId]);
	});

	it("returns [] for an empty query and never throws", async () => {
		assert.deepEqual((await searchAll("", "keyword")).results, []);
		assert.deepEqual((await searchAll("kind:note", "keyword")).results, []);
	});
});

describe("searchAll filters", () => {
	it("narrows by entry kind", async () => {
		const note = makeEntry("croissant recipe", "kind-1", "note");
		makeEntry("croissant place", "kind-2", "preference");

		const results = await searchAll("croissant kind:note", "keyword");
		assert.deepEqual(idsFrom(results.results), [note]);
	});

	it("narrows tasks by project name or id", async () => {
		const project = createProject({ name: "Work", idempotencyKey: "proj-1" });
		const workTask = createTask({ title: "standup notes", projectId: project.id }).id;
		createTask({ title: "garden plan" });

		assert.deepEqual(idsFrom((await searchAll("standup project:Work", "keyword")).results), [
			workTask,
		]);
		assert.deepEqual(idsFrom((await searchAll(`standup project:${project.id}`, "keyword")).results), [
			workTask,
		]);
	});

	it("narrows by tag name", async () => {
		const travel = createLabel({ name: "travel", idempotencyKey: "label-1" });
		const tagged = createTask({ title: "pack passport", labelIds: [travel.id] }).id;
		createTask({ title: "pack boxes" });

		assert.deepEqual(idsFrom((await searchAll("pack tag:travel", "keyword")).results), [tagged]);
	});

	it("narrows by due windows: relative, before and after", async () => {
		const near = createTask({
			title: "report near",
			dueAt: "2026-11-03T02:00:00.000Z",
			dueHasTime: true,
			dueTimezone: "Asia/Kuala_Lumpur",
		}).id;
		const far = createTask({
			title: "report far",
			dueAt: "2026-11-20T02:00:00.000Z",
			dueHasTime: true,
			dueTimezone: "Asia/Kuala_Lumpur",
		}).id;

		assert.deepEqual(idsFrom((await searchAll("report due:<7d", "keyword", { now: NOW })).results), [
			near,
		]);
		assert.deepEqual(
			idsFrom((await searchAll("report before:2026-11-06", "keyword")).results),
			[near],
		);
		assert.deepEqual(
			idsFrom((await searchAll("report after:2026-11-06", "keyword")).results),
			[far],
		);
	});

	it("returns nothing when two filters cannot describe the same owner", async () => {
		createProject({ name: "Work", idempotencyKey: "proj-2" });
		makeEntry("croissant note", "combo-1", "note");
		const results = await searchAll("croissant kind:note project:Work", "keyword");
		assert.deepEqual(results.results, [], "entries have no project, so the AND is honest");
	});
});

describe("searchAll result shape", () => {
	it("returns stable ids and the task's due stamp", async () => {
		const task = createTask({
			title: "dentist appointment",
			dueAt: "2026-11-04T01:00:00.000Z",
			dueHasTime: true,
			dueTimezone: "Asia/Kuala_Lumpur",
		});

		const results = await searchAll("dentist", "keyword");
		const hit = results.results[0];
		assert.ok(hit !== undefined);
		assert.equal(hit.ownerType, "task");
		assert.equal(hit.ownerId, task.id);
		assert.equal(hit.id, `task:${task.id}`);
		assert.equal(hit.dueAt, "2026-11-04T01:00:00.000Z");
		assert.equal(typeof hit.score, "number", "keyword mode exposes a numeric score");
	});

	it("marks semantic as unavailable when no embedding provider key is stored", async () => {
		makeEntry("a quiet note", "model-1");
		const results = await searchAll("quiet", "keyword");
		assert.equal(results.mode, "keyword");
		assert.equal(results.semanticAvailable, false);
	});
});
