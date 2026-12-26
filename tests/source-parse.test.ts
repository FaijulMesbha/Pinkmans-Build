/**
 * source-parse — upload → clean text + anchored segments. Fixtures are built
 * IN CODE (pdf-lib for PDFs, jszip for PPTX/DOCX) so the suite stays
 * deterministic with no network, no LLM, and no fixture files on disk
 * (repo test convention: node:test + assert/strict).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import JSZip from "jszip";
import { PDFDocument, StandardFonts, type PDFPage } from "pdf-lib";
import { parseSource, segmentMarkdown } from "../src/agent/subagents/source-parse.ts";

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

/** The downstream view's anchor mapper — canonical text must round-trip. */
function anchorsFromText(text: string): string[] {
	return text
		.split("\n")
		.map((line) => /^\[\[(.+?)\]\] /.exec(line)?.[1])
		.filter((a): a is string => a !== undefined);
}

// ── fixture builders ─────────────────────────────────────────────────────────

/** 3-page document PDF: title+body, scanned stand-in (empty), body with a
 *  hyphen-broken word across the line break. */
async function buildDocPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const helv = await doc.embedFont(StandardFonts.Helvetica);
	const helvBold = await doc.embedFont(StandardFonts.HelveticaBold);
	const draw = (page: PDFPage, text: string, y: number, size: number): void => {
		page.drawText(text, { x: 72, y, size, font: size >= 14 ? helvBold : helv });
	};
	const p1 = doc.addPage();
	draw(p1, "Learning Theory", 720, 24);
	draw(p1, "Spaced repetition beats massed practice.", 680, 11);
	draw(p1, "Retrieval practice strengthens memory traces.", 660, 11);
	doc.addPage(); // scanned stand-in: no text at all
	const p3 = doc.addPage();
	draw(p3, "Forgetting curves decline infor-", 720, 11);
	draw(p3, "mation over time without review.", 700, 11);
	return await doc.save();
}

/** 6-page sparse PDF — the slide-deck export shape (<350 chars/page, ≥5 pages). */
async function buildDeckPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const helv = await doc.embedFont(StandardFonts.Helvetica);
	for (let i = 1; i <= 6; i++) {
		const page = doc.addPage();
		page.drawText(`Slide ${i} line with enough text to avoid the scanned bucket.`, {
			x: 72,
			y: 700,
			size: 12,
			font: helv,
		});
	}
	return await doc.save();
}

const slideXml = (title: string, body: string): string => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:txBody><a:p><a:r><a:t>${title}</a:t></a:r></a:p>${body}</p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

/** 3-slide PPTX whose presentation.xml order deliberately DIFFERS from the
 *  filename order; one <a:br/> split paragraph, XML entities, one notes slide. */
async function buildPptx(): Promise<Uint8Array> {
	const zip = new JSZip();
	zip.file(
		"ppt/slides/slide1.xml",
		slideXml("Alpha", `<a:p><a:r><a:t>Alpha body </a:t></a:r><a:br/><a:r><a:t>continues here</a:t></a:r></a:p>`),
	);
	zip.file(
		"ppt/slides/slide2.xml",
		slideXml(
			"Beta",
			`<a:p><a:r><a:t>Beta line one</a:t></a:r></a:p><a:p><a:r><a:t>Beta line two</a:t></a:r></a:p>`,
		),
	);
	zip.file("ppt/slides/slide3.xml", slideXml("R&amp;D &lt;basics&gt;", `<a:p><a:r><a:t>Gamma body</a:t></a:r></a:p>`));
	zip.file(
		"ppt/presentation.xml",
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId11"/>
    <p:sldId id="257" r:id="rId10"/>
    <p:sldId id="258" r:id="rId12"/>
  </p:sldIdLst>
</p:presentation>`,
	);
	zip.file(
		"ppt/_rels/presentation.xml.rels",
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rId10" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId11" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
  <Relationship Id="rId12" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>
</Relationships>`,
	);
	zip.file(
		"ppt/slides/_rels/slide3.xml.rels",
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide3.xml"/>
</Relationships>`,
	);
	zip.file(
		"ppt/notesSlides/notesSlide3.xml",
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody>
    <a:p><a:r><a:t>Remember the checkpoint question.</a:t></a:r></a:p>
  </p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>`,
	);
	return await zip.generateAsync({ type: "uint8array" });
}

/** Minimal DOCX: front matter, Heading1 section, Heading2 section. The styles
 *  part maps the style IDs to the names mammoth's default style map matches. */
async function buildDocx(): Promise<Uint8Array> {
	const zip = new JSZip();
	zip.file(
		"word/document.xml",
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Some front matter before any heading.</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Photosynthesis</w:t></w:r></w:p>
    <w:p><w:r><w:t>Light reactions happen in the thylakoid membranes.</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Calvin cycle</w:t></w:r></w:p>
    <w:p><w:r><w:t>Carbon fixation occurs in the stroma.</w:t></w:r></w:p>
  </w:body>
</w:document>`,
	);
	zip.file(
		"word/styles.xml",
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>
</w:styles>`,
	);
	zip.file(
		"_rels/.rels",
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
	);
	zip.file(
		"word/_rels/document.xml.rels",
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
	);
	return await zip.generateAsync({ type: "uint8array" });
}

// ── PDF ──────────────────────────────────────────────────────────────────────

describe("source-parse — pdf", () => {
	it("reconstructs reading order, markdown headings, scanned pages, de-hyphenation", async () => {
		const parsed = await parseSource("lecture.pdf", await buildDocPdf());
		assert.equal(parsed.kind, "pdf");
		// one segment per page — page boundaries are always segment boundaries
		assert.deepEqual(parsed.segments.map((s) => s.anchor), ["p1", "p2", "p3"]);
		// page 1: heading detected (24pt vs 11pt body), rendered as markdown,
		// body lines in draw order after it
		const p1 = parsed.segments[0]!;
		assert.equal(p1.label, "page 1 · Learning Theory");
		assert.equal(p1.page, 1);
		assert.ok(p1.text.startsWith("## Learning Theory\n"), `heading markdown: ${p1.text}`);
		assert.ok(p1.text.includes("Spaced repetition beats massed practice."));
		assert.ok(p1.text.indexOf("## Learning Theory") < p1.text.indexOf("Spaced repetition"), "reading order");
		// page 2: scanned stand-in — empty segment the OCR caller replaces
		const p2 = parsed.segments[1]!;
		assert.equal(p2.text, "");
		assert.equal(p2.label, "page 2");
		assert.deepEqual(parsed.scannedPages, [2]);
		// page 3: no heading, plain body, hyphen-broken word rejoined
		const p3 = parsed.segments[2]!;
		assert.equal(p3.label, "page 3");
		assert.ok(p3.text.includes("decline information over time"), `de-hyphenated: ${p3.text}`);
		assert.ok(!p3.text.includes("-\n"), "no line-break hyphens survive");
		// canonical text: `[[anchor]] (label)` headers the downstream regexes
		assert.ok(parsed.text.startsWith("[[p1]] (page 1 · Learning Theory)\n\n## Learning Theory"));
		assert.match(parsed.text, /\[\[p2\]\] \(page 2\)/);
		assert.match(parsed.text, /\[\[p3\]\] \(page 3\)/);
		assert.deepEqual(anchorsFromText(parsed.text), ["p1", "p2", "p3"]);
	});

	it("re-labels sparse multi-page decks to slide anchors (page kept as well)", async () => {
		const parsed = await parseSource("deck.pdf", await buildDeckPdf());
		assert.equal(parsed.kind, "pdf");
		assert.deepEqual(parsed.segments.map((s) => s.anchor), ["s1", "s2", "s3", "s4", "s5", "s6"]);
		assert.deepEqual(parsed.segments.map((s) => s.slide), [1, 2, 3, 4, 5, 6]);
		assert.ok(parsed.segments.every((s) => s.page === s.slide), "page provenance kept");
		assert.equal(parsed.segments[0]!.label, "slide 1");
		assert.deepEqual(parsed.scannedPages, [], "every page beat the scanned threshold");
		// contrast with the 3-page document above: it keeps p1..p3
	});

	it("throws a clear error on non-PDF bytes instead of returning garbage", async () => {
		await assert.rejects(() => parseSource("broken.pdf", enc("this is definitely not a pdf, just text")), /Failed to parse PDF/);
	});
});

// ── PPTX ─────────────────────────────────────────────────────────────────────

describe("source-parse — pptx", () => {
	it("orders slides by presentation.xml, extracts titles, lines, entities, notes", async () => {
		const parsed = await parseSource("deck.pptx", await buildPptx());
		assert.equal(parsed.kind, "pptx");
		assert.deepEqual(parsed.segments.map((s) => s.anchor), ["s1", "s2", "s3"]);
		// display order comes from sldIdLst → r:id → rels, NOT filenames:
		// slide2.xml ("Beta") is presented first
		assert.equal(parsed.segments[0]!.text, "## Beta\nBeta line one\nBeta line two");
		// <a:br/> and run order inside one paragraph become separate lines
		assert.equal(parsed.segments[1]!.text, "## Alpha\nAlpha body\ncontinues here");
		// entities decoded; speaker notes ride along under "Notes:"
		assert.equal(
			parsed.segments[2]!.text,
			"## R&D <basics>\nGamma body\n\nNotes:\nRemember the checkpoint question.",
		);
		for (const [i, seg] of parsed.segments.entries()) {
			assert.equal(seg.label, `slide ${i + 1}`);
			assert.equal(seg.slide, i + 1);
			assert.equal(seg.page, undefined, "pptx has no page provenance");
		}
		assert.deepEqual(anchorsFromText(parsed.text), ["s1", "s2", "s3"]);
	});

	it("throws a clear error on non-zip bytes instead of returning garbage", async () => {
		await assert.rejects(() => parseSource("broken.pptx", enc("not a zip at all")), /Failed to parse PPTX/);
	});
});

// ── DOCX ─────────────────────────────────────────────────────────────────────

describe("source-parse — docx", () => {
	it("maps Heading styles to markdown sections with sec anchors", async () => {
		const parsed = await parseSource("notes.docx", await buildDocx());
		assert.equal(parsed.kind, "docx");
		assert.deepEqual(parsed.segments.map((s) => s.anchor), ["sec0", "sec1", "sec2"]);
		const front = parsed.segments[0]!;
		assert.equal(front.label, "Front matter");
		assert.equal(front.page, undefined);
		assert.equal(front.slide, undefined);
		assert.ok(front.text.startsWith("Some front matter"));
		const h1 = parsed.segments[1]!;
		assert.equal(h1.label, "Section: Photosynthesis");
		assert.ok(h1.text.startsWith("# Photosynthesis"), `h1 markdown: ${h1.text}`);
		assert.ok(h1.text.includes("thylakoid membranes"));
		const h2 = parsed.segments[2]!;
		assert.equal(h2.label, "Section: Calvin cycle");
		assert.ok(h2.text.startsWith("## Calvin cycle"), `h2 markdown: ${h2.text}`);
		assert.deepEqual(anchorsFromText(parsed.text), ["sec0", "sec1", "sec2"]);
	});
});

// ── markdown / plain text ────────────────────────────────────────────────────

describe("source-parse — markdown and plain text", () => {
	it("segments md at headings; front matter gets sec0; .markdown alias works", async () => {
		const md = ["Intro line before any heading.", "", "# Alpha Section", "Alpha body.", "", "## Beta Section", "Beta body."].join(
			"\n",
		);
		for (const name of ["notes.md", "notes.markdown"]) {
			const parsed = await parseSource(name, enc(md));
			assert.equal(parsed.kind, "md", name);
			assert.deepEqual(parsed.segments.map((s) => s.anchor), ["sec0", "sec1", "sec2"], name);
			assert.equal(parsed.segments[0]!.label, "Front matter");
			assert.equal(parsed.segments[0]!.text, "Intro line before any heading.");
			assert.equal(parsed.segments[1]!.label, "Section: Alpha Section");
			assert.equal(parsed.segments[1]!.text, "# Alpha Section\nAlpha body.");
			assert.equal(parsed.segments[2]!.text, "## Beta Section\nBeta body.");
		}
	});

	it("txt: plain text is one anchored full-text segment; ATX headings make it md", async () => {
		const plain = await parseSource("notes.txt", enc("plain notes\nsecond line"));
		assert.equal(plain.kind, "txt");
		assert.equal(plain.segments.length, 1);
		assert.equal(plain.segments[0]!.anchor, "p1");
		assert.equal(plain.segments[0]!.label, "full text");
		assert.equal(plain.segments[0]!.page, undefined);
		assert.equal(plain.segments[0]!.text, "plain notes\nsecond line");
		// structure is there and should be kept
		const headed = await parseSource("notes.txt", enc("# Heading\nbody"));
		assert.equal(headed.kind, "md");
		assert.deepEqual(headed.segments.map((s) => s.anchor), ["sec1"]);
	});

	it("segmentMarkdown: labels truncate at 60 chars, consecutive headings, empty front matter omitted", () => {
		const long = "# " + "X".repeat(100);
		assert.deepEqual(segmentMarkdown(`${long}\nbody`).map((s) => s.label), [`Section: ${"X".repeat(60)}`]);
		// heading-only doc; empty front matter (before "# A") omitted
		const chained = segmentMarkdown("# A\n\n## B\n\n### C\n");
		assert.deepEqual(chained.map((s) => s.anchor), ["sec1", "sec2", "sec3"]);
		assert.deepEqual(chained.map((s) => s.text), ["# A", "## B", "### C"]);
		// heading-free markdown is one Front matter segment
		const headingFree = segmentMarkdown("just\nlines\nof text");
		assert.deepEqual(headingFree.map((s) => [s.anchor, s.label]), [["sec0", "Front matter"]]);
		assert.equal(headingFree[0]!.text, "just\nlines\nof text");
		// #### and bare "#" are NOT section boundaries
		const levels = segmentMarkdown("## Kept\n#### skipped\nplain");
		assert.equal(levels.length, 1);
		assert.ok(levels[0]!.text.includes("#### skipped"));
	});
});

// ── HTML ─────────────────────────────────────────────────────────────────────

describe("source-parse — html", () => {
	it("extracts the article (Readability + Turndown) and segments it like docx", async () => {
		const html = `<!doctype html><html><head><title>T</title></head><body><article>
			<h1>Cell Respiration</h1>
			<p>Glycolysis happens in the cytoplasm and splits glucose into pyruvate, yielding a small amount of ATP for the cell to use.</p>
			<h2>Krebs cycle</h2>
			<p>The Krebs cycle runs in the mitochondrial matrix and donates electrons to the electron transport chain for oxidative phosphorylation.</p>
			</article></body></html>`;
		const parsed = await parseSource("page.html", enc(html));
		assert.equal(parsed.kind, "html");
		// no front matter — the article starts at its (title-normalized) heading
		assert.deepEqual(parsed.segments.map((s) => s.anchor), ["sec1", "sec2"]);
		assert.match(parsed.segments[0]!.text, /^## Cell Respiration\n/);
		assert.match(parsed.segments[1]!.text, /^## Krebs cycle\n/);
		assert.ok(parsed.segments[0]!.text.includes("Glycolysis happens in the cytoplasm"));
		assert.deepEqual(anchorsFromText(parsed.text), ["sec1", "sec2"]);
		// .htm alias — same path
		const htm = await parseSource("page.htm", enc(html));
		assert.equal(htm.kind, "html");
		assert.deepEqual(htm.segments.map((s) => s.anchor), ["sec1", "sec2"]);
	});
});

// ── dispatch / refusal ───────────────────────────────────────────────────────

describe("source-parse — dispatch", () => {
	it("names the extension in the unsupported-type error", async () => {
		await assert.rejects(() => parseSource("scan.exe", enc("whatever")), /Unsupported source type: \.exe/);
		await assert.rejects(() => parseSource("noext", enc("whatever")), /Unsupported source type:/);
	});
});
