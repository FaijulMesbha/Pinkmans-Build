/**
 * Segment 23 · tasks 23.2 + 23.3 — the material store.
 *
 * Upload → deterministic parse → segment rows → index → delete. Fixtures
 * are built IN CODE (pdf-lib for the PDF, jszip for the PPTX) so the suite
 * is hermetic — no network, no real textbook on disk.
 *
 * What is pinned here: the original lands under `data/materials/<id>/`, the
 * parse writes `text.md` + `segments.json`, one `material_segments` row per
 * segment, the index finds a word from the parsed text, a re-parse replaces
 * its own rows, a failed parse keeps the upload re-parseable, and deleting
 * removes rows + dir + search hits.
 *
 * Hermetic like every waffle test: LH_DATA_DIR before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import JSZip from "jszip";
import { PDFDocument, StandardFonts } from "pdf-lib";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-materials-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const academic = await import("../src/server/waffle/academic.ts");
const materials = await import("../src/server/waffle/materials.ts");
const { searchKeyword } = await import("../src/server/waffle/search-index.ts");

/** Sat 7 Nov 2026, 10:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-07T02:00:00.000Z");

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
	fs.rmSync(SETTINGS_FILE, { force: true });
	fs.rmSync(materials.materialsRoot(), { recursive: true, force: true });
}

beforeEach(freshDb);

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function seededCourse(): string {
	const term = academic.createTerm({ name: "Semester 1", now: NOW });
	return academic.createCourse({
		termId: term.id,
		code: "LQAD 2002",
		title: "Arabic Reading",
		now: NOW,
	}).id;
}

/** One-page PDF with a heading and a body line long enough not to read as scanned. */
async function buildPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const bold = await doc.embedFont(StandardFonts.HelveticaBold);
	const page = doc.addPage();
	page.drawText("Chapter One", { x: 72, y: 720, size: 24, font: bold });
	page.drawText("The Arabic textbook opens with a chapter on reading.", {
		x: 72,
		y: 680,
		size: 11,
		font,
	});
	return await doc.save();
}

/** One-slide PPTX; the filename order is the only order signal needed. */
async function buildPptx(): Promise<Uint8Array> {
	const zip = new JSZip();
	zip.file(
		"ppt/slides/slide1.xml",
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody>
    <a:p><a:r><a:t>Selamat datang</a:t></a:r></a:p>
    <a:p><a:r><a:t>Bahasa Melayu untuk kelas</a:t></a:r></a:p>
  </p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>`,
	);
	return await zip.generateAsync({ type: "uint8array" });
}

async function uploadedPdf(courseId: string) {
	const bytes = await buildPdf();
	return materials.createMaterial(
		{ courseId, kind: "book", title: "LQAD 2002", filename: "lqad.pdf", mime: "application/pdf", bytes },
		{ now: NOW },
	);
}

describe("create + parse", () => {
	it("stores the original under data/materials/<id>/ and parses a PDF into segments", async () => {
		const courseId = seededCourse();
		const material = await uploadedPdf(courseId);

		assert.equal(material.status, "uploaded");
		assert.equal(material.kind, "book");
		assert.equal(material.courseId, courseId);
		assert.equal(material.originalName, "lqad.pdf");
		assert.ok(material.filePath.startsWith(materials.materialsRoot()));
		assert.equal(material.filePath, path.join(materials.materialDir(material.id), "original.pdf"));
		assert.equal(fs.statSync(material.filePath).size, material.bytes);
		assert.equal(fs.existsSync(material.filePath), true);

		const { material: parsed, error } = await materials.parseMaterial(material.id, { now: NOW });
		assert.equal(error, null);
		assert.equal(parsed.status, "parsed");
		assert.equal(parsed.parseError, null);
		assert.ok(parsed.textPath !== null);
		assert.equal(parsed.textPath, path.join(materials.materialDir(material.id), "text.md"));
		assert.ok(fs.readFileSync(parsed.textPath ?? "", "utf8").includes("Chapter One"));
		assert.equal(fs.existsSync(path.join(materials.materialDir(material.id), "segments.json")), true);
		assert.equal(parsed.pages, 1);

		const segments = materials.listMaterialSegments(material.id);
		assert.ok(segments.length >= 1);
		assert.equal(segments[0]?.anchor, "p1");
		assert.equal(segments[0]?.page, 1);
		assert.equal(segments[0]?.ord, 1);
		assert.ok((segments[0]?.text ?? "").includes("## Chapter One"));

		const hits = searchKeyword("textbook");
		const hit = hits.find((candidate) => candidate.ownerType === "material_segment");
		assert.ok(hit, "the parsed text is searchable");
		assert.equal(hit?.ownerId, segments[0]?.id);
	});

	it("stores paths relative to the data dir but returns them absolute", async () => {
		const courseId = seededCourse();
		const uploaded = await uploadedPdf(courseId);
		const parsed = (await materials.parseMaterial(uploaded.id, { now: NOW })).material;

		const row = waffleDb()
			.prepare("SELECT file_path, text_path FROM materials WHERE id = ?")
			.get(uploaded.id) as { file_path: string; text_path: string | null };
		assert.equal(path.isAbsolute(row.file_path), false, "the stored original path is relative");
		assert.equal(row.text_path, path.join("materials", uploaded.id, "text.md"));
		assert.equal(uploaded.filePath, path.join(materials.materialDir(uploaded.id), "original.pdf"));
		assert.equal(parsed.textPath, path.join(materials.materialDir(uploaded.id), "text.md"));
		assert.equal(fs.existsSync(parsed.textPath ?? ""), true);
	});

	it("parses a PPTX (slide anchors) and searches the slide text", async () => {
		const courseId = seededCourse();
		const bytes = await buildPptx();
		const material = materials.createMaterial(
			{
				courseId,
				kind: "slides",
				title: "Malay week 1",
				language: "ms",
				filename: "minggu1.pptx",
				mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
				bytes,
			},
			{ now: NOW },
		);
		assert.equal(material.language, "ms");

		const { material: parsed } = await materials.parseMaterial(material.id, { now: NOW });
		assert.equal(parsed.status, "parsed");
		assert.equal(parsed.pages, 1);
		const segments = materials.listMaterialSegments(material.id);
		assert.equal(segments[0]?.anchor, "s1");
		assert.equal(segments[0]?.label, "slide 1");
		assert.ok((segments[0]?.text ?? "").includes("Selamat datang"));

		const hit = searchKeyword("Selamat").find((candidate) => candidate.ownerId === segments[0]?.id);
		assert.ok(hit, "slide text is searchable");
	});

	it("inherits the course language when the upload does not name one", async () => {
		const courseId = seededCourse();
		academic.updateCourse(courseId, { language: "ar" }, { now: NOW });
		const material = await uploadedPdf(courseId);
		assert.equal(material.language, "ar");

		const named = materials.createMaterial(
			{ courseId, kind: "notes", title: "Extra", language: "ms", filename: "x.md", bytes: new TextEncoder().encode("# Hi\n\nSome notes.") },
			{ now: NOW },
		);
		assert.equal(named.language, "ms");
	});

	it("re-parses idempotently: the segment rows and index rows are replaced, not duplicated", async () => {
		const courseId = seededCourse();
		const material = await uploadedPdf(courseId);
		await materials.parseMaterial(material.id, { now: NOW });
		const first = materials.listMaterialSegments(material.id);

		await materials.parseMaterial(material.id, { now: NOW });
		const second = materials.listMaterialSegments(material.id);
		assert.equal(second.length, first.length);
		assert.notDeepEqual(
			second.map((segment) => segment.id),
			first.map((segment) => segment.id),
			"the old rows were replaced",
		);

		const count = waffleDb()
			.prepare("SELECT COUNT(*) AS n FROM material_segments WHERE material_id = ?")
			.get(material.id) as { n: number };
		assert.equal(count.n, second.length);

		const indexRows = waffleDb()
			.prepare(
				"SELECT COUNT(*) AS n FROM search_index WHERE owner_type = 'material_segment' AND owner_id IN (SELECT id FROM material_segments WHERE material_id = ?)",
			)
			.get(material.id) as { n: number };
		assert.equal(indexRows.n, second.length);

		const stale = waffleDb()
			.prepare("SELECT COUNT(*) AS n FROM search_index WHERE owner_id = ?")
			.get(first[0]?.id ?? "") as { n: number };
		assert.equal(stale.n, 0, "the pre-re-parse index rows are gone");
	});
});

describe("broken text layers", () => {
	it("labels a page the parser flagged instead of showing it as silently empty", async () => {
		const courseId = seededCourse();
		// One page with no text at all — the pdfjs/scan stand-in.
		const doc = await PDFDocument.create();
		doc.addPage();
		const bytes = await doc.save();
		const material = materials.createMaterial(
			{ courseId, kind: "book", title: "Scanned", filename: "scan.pdf", mime: "application/pdf", bytes },
			{ now: NOW },
		);
		const { material: parsed } = await materials.parseMaterial(material.id, { now: NOW });
		assert.equal(parsed.status, "parsed");
		const segments = materials.listMaterialSegments(material.id);
		assert.equal(segments.length, 1);
		assert.match(segments[0]?.label ?? "", /text layer may be broken — OCR this page/u);
	});
});

describe("parse failure", () => {
	it("records failed + the message and leaves the upload usable", async () => {
		const courseId = seededCourse();
		const material = materials.createMaterial(
			{
				courseId,
				kind: "book",
				title: "Broken",
				filename: "broken.pdf",
				mime: "application/pdf",
				bytes: new TextEncoder().encode("this is definitely not a PDF"),
			},
			{ now: NOW },
		);

		const { material: failed, error } = await materials.parseMaterial(material.id, { now: NOW });
		assert.equal(failed.status, "failed");
		assert.ok(error !== null && error.length > 0);
		assert.equal(failed.parseError, error);
		assert.equal(fs.existsSync(failed.filePath), true, "the original is kept");
		assert.equal(failed.textPath, null);
		assert.equal(materials.listMaterialSegments(material.id).length, 0);

		// The row and the file survive, so a later re-parse or a delete works.
		assert.equal(materials.getMaterial(material.id)?.status, "failed");
		materials.deleteMaterial(material.id, { now: NOW });
		assert.equal(materials.getMaterial(material.id), null);
		assert.equal(fs.existsSync(materials.materialDir(material.id)), false);
	});
});

describe("delete", () => {
	it("removes the row, the segments, the index rows and the directory", async () => {
		const courseId = seededCourse();
		const material = await uploadedPdf(courseId);
		await materials.parseMaterial(material.id, { now: NOW });
		assert.ok(searchKeyword("textbook").length > 0);

		materials.deleteMaterial(material.id, { now: NOW });

		assert.equal(materials.getMaterial(material.id), null);
		assert.equal(materials.listMaterials(courseId).length, 0);
		assert.equal(materials.listMaterialSegments(material.id).length, 0);
		assert.equal(fs.existsSync(materials.materialDir(material.id)), false);
		const indexRows = waffleDb()
			.prepare("SELECT COUNT(*) AS n FROM search_index WHERE owner_type = 'material_segment'")
			.get() as { n: number };
		assert.equal(indexRows.n, 0);
		assert.deepEqual(searchKeyword("textbook"), []);
	});
});

describe("caps and types", () => {
	it("rejects an upload over the 60 MB cap", async () => {
		const courseId = seededCourse();
		const fake = new Uint8Array(8);
		Object.defineProperty(fake, "byteLength", { value: materials.MATERIAL_MAX_BYTES + 1 });
		assert.throws(
			() =>
				materials.createMaterial(
					{ courseId, kind: "book", title: "Too big", filename: "big.pdf", bytes: fake },
					{ now: NOW },
				),
			materials.MaterialSizeError,
		);
		assert.equal(materials.listMaterials(courseId).length, 0);
	});

	it("rejects an unsupported type and an unknown kind/language", async () => {
		const courseId = seededCourse();
		assert.throws(
			() =>
				materials.createMaterial(
					{ courseId, kind: "book", title: "Zip", filename: "x.zip", mime: "application/zip", bytes: new Uint8Array(3) },
					{ now: NOW },
				),
			materials.MaterialTypeError,
		);
		assert.throws(
			() =>
				materials.createMaterial(
					{ courseId, kind: "poster", title: "Bad kind", filename: "x.pdf", bytes: someBytes() },
					{ now: NOW },
				),
			/kind must be/,
		);
		assert.throws(
			() =>
				materials.createMaterial(
					{ courseId, kind: "book", title: "Bad language", language: "fr", filename: "x.pdf", bytes: someBytes() },
					{ now: NOW },
				),
			/language must be/,
		);
	});

	it("resolves the extension from the mime when the filename has none", () => {
		assert.equal(materials.resolveMaterialExtension("blob", "application/pdf"), "pdf");
		assert.equal(materials.resolveMaterialExtension("notes.txt", "text/markdown"), "txt");
		assert.equal(materials.resolveMaterialExtension("x.markdown", null), "md");
		assert.equal(materials.resolveMaterialExtension("x.zip", "application/zip"), null);
	});
});

function someBytes(): Uint8Array {
	return new TextEncoder().encode("x");
}
