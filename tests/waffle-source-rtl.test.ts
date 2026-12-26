/**
 * Segment 23 · task 23.3 — Arabic-safe PDF line reconstruction.
 *
 * Pure: crafted `PdfTextItem[]`, no PDF file and no pdfjs. The rules:
 *   - an LTR line keeps M1's exact left→right reconstruction (regression);
 *   - an RTL line (majority Arabic letters) orders its runs right→left;
 *   - a mixed line follows its majority;
 *   - the assembled text is NFKC, so presentation forms become base letters
 *     in the STORED display text too;
 *   - a page whose layer is symbol soup or whose RTL runs overlap is
 *     flagged for OCR through the existing `scannedPages` channel.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	lineIsRtl,
	pageLooksBroken,
	pdfLines,
	type PdfTextItem,
} from "../src/agent/subagents/source-parse.ts";

/** A pdfjs-shaped text run: baseline y, left edge x, advance width. */
function run(str: string, x: number, width: number, y = 700, height = 12): PdfTextItem {
	return { str, transform: [1, 0, 0, 1, x, y], height, width };
}

const ARABIC = "مرحبا";
const ARABIC_2 = "بكم";
/** "الكتاب" in Arabic presentation forms (what a glyph-encoded PDF emits). */
const PRESENTATION = "ﺍﻟﻜﺘﺎﺏ";

describe("pdfLines — LTR is unchanged", () => {
	it("orders left→right, inserts a space only across a real gap", () => {
		const lines = pdfLines([run("Hello", 72, 30), run("world", 110, 30)]);
		assert.equal(lines.length, 1);
		assert.equal(lines[0]?.text, "Hello world");
	});

	it("joins touching runs without inventing a space", () => {
		const lines = pdfLines([run("Hel", 72, 18), run("lo", 90, 12)]);
		assert.equal(lines[0]?.text, "Hello");
	});

	it("keeps one line per y bucket, top→bottom", () => {
		const lines = pdfLines([run("second", 72, 40, 680), run("first", 72, 30, 720)]);
		assert.deepEqual(
			lines.map((line) => line.text),
			["first", "second"],
		);
		const sized = pdfLines([run("big", 72, 30, 700, 24), run("small", 72, 30, 680, 10)]);
		assert.equal(sized[0]?.size, 24);
	});
});

describe("pdfLines — RTL lines", () => {
	it("orders an Arabic line's runs right→left (word order preserved)", () => {
		// Visual order: بكم at x 140 (left), مرحبا at x 200 (right).
		const lines = pdfLines([run(ARABIC_2, 140, 40), run(ARABIC, 200, 50)]);
		assert.equal(lines[0]?.text, `${ARABIC} ${ARABIC_2}`);
	});

	it("treats a majority-Arabic mixed line as RTL", () => {
		// "مرحبا hi": hi sits to the left of the Arabic run.
		const lines = pdfLines([run("hi", 130, 20), run(ARABIC, 200, 50)]);
		assert.equal(lines[0]?.text, `${ARABIC} hi`);
	});

	it("keeps a majority-Latin mixed line LTR", () => {
		const lines = pdfLines([run("Chapter", 72, 60), run(ARABIC, 140, 50)]);
		assert.equal(lines[0]?.text, `Chapter ${ARABIC}`);
	});

	it("folds presentation forms to base letters with NFKC", () => {
		const lines = pdfLines([run(PRESENTATION, 200, 60)]);
		assert.equal(lines[0]?.text, "الكتاب");
		assert.notEqual(lines[0]?.text, PRESENTATION);
	});

	it("classifies a line by its letters, not its spaces or digits", () => {
		assert.equal(lineIsRtl(`123 ${ARABIC}`), true);
		assert.equal(lineIsRtl("LQAD 2002"), false);
		assert.equal(lineIsRtl(""), false);
		assert.equal(lineIsRtl(PRESENTATION), true);
	});
});

describe("pageLooksBroken — the OCR flag", () => {
	it("is false for an ordinary page", () => {
		const items = [run("Chapter One", 72, 70, 720), run("The Arabic textbook opens here.", 72, 160, 680)];
		assert.equal(pageLooksBroken(items, items.map((item) => item.str).join("")), false);
	});

	it("is true for a symbol-soup layer", () => {
		const soup = "■■■▲▲▲◆◆◆●●●%%%@@@###$$$&&&■■■▲▲▲◆◆◆●●●%%%@@@###$$$&&&";
		assert.equal(pageLooksBroken([run(soup, 72, 140)], soup), true);
	});

	it("is true when an Arabic page's runs overlap (a scrambled layer)", () => {
		const items = [run(ARABIC, 100, 80), run(ARABIC_2, 110, 80), run(ARABIC, 120, 80)];
		assert.equal(pageLooksBroken(items, items.map((item) => item.str).join("")), true);
	});

	it("is false for an Arabic page with sane run boxes", () => {
		const items = [run(ARABIC, 200, 50), run(ARABIC_2, 140, 40)];
		assert.equal(pageLooksBroken(items, items.map((item) => item.str).join("")), false);
	});

	it("does not double-flag a page that is already empty", () => {
		assert.equal(pageLooksBroken([], ""), false);
	});
});
