/**
 * Segment 22 · task 22.2 — Arabic and Malay keyword search through the real
 * FTS5 index.
 *
 * The three measured failures from the brief, verbatim:
 *
 *   stored "كِتَابٌ"   query "كتاب"   -> 0 rows   (now 1)
 *   stored "الْقُرْآن" query "القرآن" -> 0 rows   (now 1)
 *   stored "ﺍﻟﻜﺘﺎﺏ"  query "الكتاب" -> 0 rows   (now 1, presentation forms)
 *
 * Also pinned: the symmetry the fold buys (a vocalised QUERY finds a bare
 * stored word), that Bangla and Malay keyword behaviour is unchanged, that
 * the stored/displayed text is never rewritten, and that a database written
 * before the search form existed repairs itself on the first search.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-arabic-test-"));
process.env.LH_DATA_DIR = DATA_DIR;
process.env.WAFFLE_ML_NO_AUTOTICK = "1";

const { PATHS } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { createEntry, getEntry, updateEntry } = await import("../src/server/waffle/entries.ts");
const { searchKeyword, rebuildSearchIndex } = await import("../src/server/waffle/search-index.ts");
const { searchAll } = await import("../src/server/waffle/search.ts");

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

/** One entry whose TITLE is `text` and whose BODY is `body`. */
function makeEntry(text: string, key: string, body = ""): string {
	const id = createEntry({ text, idempotencyKey: key }).entry.id;
	if (body !== "") updateEntry(id, { body });
	return id;
}

function foundIds(query: string): string[] {
	return searchKeyword(query).map((hit) => hit.ownerId);
}

describe("the three measured Arabic failures", () => {
	it("stored 'كِتَابٌ' is found by the bare query 'كتاب'", () => {
		const id = makeEntry("كِتَابٌ", "harakat-1");
		assert.deepEqual(foundIds("كتاب"), [id]);
	});

	it("stored 'الْقُرْآن' is found by the bare query 'القرآن'", () => {
		const id = makeEntry("الْقُرْآن", "harakat-2");
		assert.deepEqual(foundIds("القرآن"), [id]);
	});

	it("stored presentation forms 'ﺍﻟﻜﺘﺎﺏ' are found by the query 'الكتاب'", () => {
		const id = makeEntry("ﺍﻟﻜﺘﺎﺏ", "presentation-1");
		assert.deepEqual(foundIds("الكتاب"), [id]);
	});

	it("the three rows do not swallow each other's queries", () => {
		const book = makeEntry("كِتَابٌ", "distinct-1");
		const quran = makeEntry("الْقُرْآن", "distinct-2");
		const pdf = makeEntry("ﺍﻟﻜﺘﺎﺏ", "distinct-3");

		assert.deepEqual(foundIds("كتاب"), [book]);
		assert.deepEqual(foundIds("القرآن"), [quran]);
		assert.deepEqual(foundIds("الكتاب"), [pdf]);
	});
});

describe("the fold is symmetric", () => {
	it("a query WITH harakat finds a bare stored word", () => {
		const id = makeEntry("كتاب", "symmetry-1");
		assert.deepEqual(foundIds("كِتَابٌ"), [id], "the query is folded like the index");
	});

	it("a query with presentation forms finds a normal stored word", () => {
		const id = makeEntry("الكتاب", "symmetry-2");
		assert.deepEqual(foundIds("ﺍﻟﻜﺘﺎﺏ"), [id]);
	});

	it("alef/yaa/taa-marbuta spellings find one another", () => {
		const id = makeEntry("مدرسة", "variants-1");
		assert.deepEqual(foundIds("مدرسه"), [id], "taa marbuta folds on both sides");
		assert.deepEqual(foundIds("مَدْرَسَة"), [id], "the vocalised query folds too");
	});

	it("Arabic-Indic digits in a query match ASCII digits in the text", () => {
		const id = makeEntry("سنة 2026", "digits-1");
		assert.deepEqual(foundIds("٢٠٢٦"), [id]);
	});
});

describe("the stored text is never the search form", () => {
	it("the entry keeps its harakat and the index holds the fold", () => {
		const id = makeEntry("كِتَابٌ", "display-1", "الْقُرْآنُ الْكَرِيمُ");

		// The source table: untouched, exactly as typed.
		const entry = getEntry(id);
		assert.equal(entry?.title, "كِتَابٌ");
		assert.equal(entry?.body, "الْقُرْآنُ الْكَرِيمُ");

		// The projection: folded. This is the one place the fold may live.
		const row = waffleDb()
			.prepare("SELECT title, body FROM search_index WHERE owner_type = 'entry' AND owner_id = ?")
			.get(id) as { title: string; body: string } | undefined;
		assert.equal(row?.title, "كتاب");
		assert.equal(row?.body, "القران الكريم");
	});

	it("search results show the words as typed, not the folded index", async () => {
		const id = makeEntry("كِتَابٌ", "display-2", "الْقُرْآنُ الْكَرِيمُ");

		// The bare query finds the vocalised body, and the result still shows
		// the harakat — title from the source row, snippet cut around the match
		// in the source row's words.
		const results = await searchAll("القرآن", "keyword");
		const hit = results.results.find((row) => row.ownerId === id);
		assert.ok(hit !== undefined);
		assert.equal(hit.title, "كِتَابٌ", "the display title keeps its harakat");
		assert.match(hit.snippet, /الْقُرْآن/u, "the snippet quotes the stored body");
	});

	it("a snippet still quotes an OCR transcript that only the projection holds", async () => {
		// `extra` (media words, tags) has no source-table body of its own, so the
		// folded projection is the honest fallback — same words, no diacritics.
		const id = makeEntry("a photo of the syllabus", "display-3");
		const { addMedia, applyMediaOcrResult } = await import("../src/server/waffle/media.ts");
		const media = addMedia("entry", id, {
			bytes: Uint8Array.from([1, 2, 3]),
			mime: "image/png",
			filename: "syllabus.png",
		});
		applyMediaOcrResult(media.id, { state: "done", text: "الْقُرْآنُ الْكَرِيمُ" });

		const results = await searchAll("القرآن", "keyword");
		const hit = results.results.find((row) => row.ownerId === id);
		assert.ok(hit !== undefined);
		assert.ok(hit.snippet.includes("القران"), `snippet was ${JSON.stringify(hit.snippet)}`);
	});
});

describe("Bangla and Malay keyword behaviour is unchanged", () => {
	it("a Bangla transcript is still found by a Bangla word, marks intact", () => {
		const id = makeEntry("voice note", "bangla-1", "আজকের সকালটা খুব শান্ত ছিল");
		assert.deepEqual(foundIds("শান্ত"), [id]);
		assert.deepEqual(foundIds("খুব শান্ত"), [id]);
		assert.deepEqual(foundIds("বৃষ্টি"), [], "and a word that is not there stays unfound");
	});

	it("Malay exact words and reduplication still match", () => {
		const reduplicated = makeEntry("rumah-rumah", "malay-1");
		assert.deepEqual(foundIds("rumah"), [reduplicated]);
		assert.deepEqual(foundIds("rumah-rumah"), [reduplicated]);
	});

	it("Malay affixes are still the semantic path's job, not FTS's", () => {
		// The tokenizer is not a stemmer (addendum: "affixed forms need the
		// semantic path"). Pinned so nobody "fixes" it by stripping prefixes.
		const id = makeEntry("membaca buku", "malay-2");
		assert.deepEqual(foundIds("baca"), []);
		assert.deepEqual(foundIds("membaca"), [id], "the whole word still matches");
	});
});

describe("a pre-search-form database repairs itself once", () => {
	it("raw rows written by the old build become findable on the first search", () => {
		const id = makeEntry("كِتَابٌ", "repair-1", "الْقُرْآنُ الْكَرِيمُ");

		// Simulate the host's database: the projection holds the RAW text and the
		// FTS row was built from it (what segment 05 wrote before segment 22).
		waffleDb()
			.prepare("UPDATE search_index SET title = ?, body = ? WHERE owner_id = ?")
			.run("كِتَابٌ", "الْقُرْآنُ الْكَرِيمُ", id);
		waffleDb().exec("INSERT INTO search_fts (search_fts) VALUES ('rebuild')");

		// No search has run against this handle yet, so the one-shot probe is
		// armed: the first query re-projects every row through the normalizer.
		assert.deepEqual(foundIds("كتاب"), [id]);

		const row = waffleDb()
			.prepare("SELECT title FROM search_index WHERE owner_id = ?")
			.get(id) as { title: string } | undefined;
		assert.equal(row?.title, "كتاب", "the rebuild rewrote the projection as the search form");
	});

	it("a fresh database is not rebuilt (nothing to repair)", () => {
		assert.equal(rebuildSearchIndex(), 0, "a fresh index has no rows to project");
		assert.deepEqual(foundIds("anything"), []);
	});
});
