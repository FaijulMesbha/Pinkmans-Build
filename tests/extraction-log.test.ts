/**
 * Extraction-journal tests (waffle fork, docs/waffle.md #15) — the
 * bounded in-memory feed behind the real-time panel. Pure core: no
 * LH_DATA_DIR needed (the module does no IO). The journal is a
 * per-process globalThis ring — clearExtractionLog() first keeps every
 * test order-independent.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
	EXTRACTION_LOG_CAP,
	EXTRACTION_LOG_TAIL,
	clearExtractionLog,
	extractionLogDepth,
	readExtractionLog,
	recordExtractionLog,
} from "../src/core/extraction-log.ts";
import { subscribe } from "../src/core/events.ts";

function line(n: number, over: Partial<Parameters<typeof recordExtractionLog>[0]> = {}) {
	return recordExtractionLog({
		jobKey: `src_t#${n}`,
		sourceId: "src_t",
		kind: "notes",
		stage: "extract",
		level: "info",
		message: `step ${n}`,
		...over,
	});
}

test("journal: stamps monotonic seq + time, reads back oldest first", () => {
	clearExtractionLog();
	const a = line(1);
	const b = line(2);
	assert.ok(b.seq > a.seq, "seq increases");
	assert.ok(b.at >= a.at, "time never goes back");
	const page = readExtractionLog(0);
	assert.deepEqual(page.entries.map((e) => e.seq), [a.seq, b.seq], "oldest first");
	assert.equal(page.cursor, b.seq, "cursor rides the newest seq");
	assert.equal(page.entries[0]!.message, "step 1");
	assert.equal(page.entries[0]!.jobKey, "src_t#1");
	assert.equal(page.entries[0]!.sourceId, "src_t", "sourceId is the key's id part, not the chunk key");
});

test("journal: since returns only newer lines (the panel's incremental poll)", () => {
	clearExtractionLog();
	const a = line(1);
	line(2);
	line(3);
	const page = readExtractionLog(a.seq);
	assert.equal(page.entries.length, 2);
	assert.equal(page.entries[0]!.message, "step 2");
	assert.equal(page.cursor, readExtractionLog().cursor, "cursor is the journal's head either way");
});

test("journal: the ring is capped, evicting the oldest", () => {
	clearExtractionLog();
	for (let i = 0; i < EXTRACTION_LOG_CAP + 5; i++) line(i);
	assert.equal(extractionLogDepth(), EXTRACTION_LOG_CAP, "cap holds");
	const page = readExtractionLog();
	assert.ok(page.entries.length <= EXTRACTION_LOG_TAIL, "read respects the tail window");
	assert.equal(
		page.entries[page.entries.length - 1]!.message,
		`step ${EXTRACTION_LOG_CAP + 4}`,
		"the newest line survives",
	);
});

test("journal: an explicit small tail returns the LAST N, cursor still the head", () => {
	clearExtractionLog();
	for (let i = 0; i < 10; i++) line(i);
	const page = readExtractionLog(0, 3);
	assert.equal(page.entries.length, 3);
	assert.equal(page.entries[0]!.message, "step 7", "the tail, not the head");
	assert.equal(page.cursor, readExtractionLog().cursor, "cursor still covers everything recorded");
});

test("journal: each record pokes activity-changed (notify-then-fetch)", () => {
	clearExtractionLog();
	const seen: string[] = [];
	const off = subscribe((event) => seen.push(event.type));
	try {
		line(1);
		assert.deepEqual(seen, ["activity-changed"], "one poke per record");
	} finally {
		off();
	}
});

test("journal: levels and stages ride through untouched", () => {
	clearExtractionLog();
	const entry = line(1, { level: "error", stage: "merge", kind: "chat", jobKey: "chat9", sourceId: "chat9" });
	assert.equal(entry.level, "error");
	assert.equal(entry.stage, "merge");
	assert.equal(entry.kind, "chat");
	const page = readExtractionLog(entry.seq - 1);
	assert.equal(page.entries[0]!.level, "error");
});

test("journal: clear resets depth and cursor", () => {
	clearExtractionLog();
	line(1);
	clearExtractionLog();
	assert.equal(extractionLogDepth(), 0);
	const page = readExtractionLog();
	assert.deepEqual(page.entries, []);
	assert.equal(page.cursor, 0);
});
