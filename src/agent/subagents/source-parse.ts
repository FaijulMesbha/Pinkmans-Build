import * as path from "node:path";

import JSZip from "jszip";
import mammoth from "mammoth";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";

import { standardFontsDir } from "./pdf-ops.ts";

/**
 * Upload → clean text + anchored segments, for the notes-import pipeline.
 * The import route used to read every upload as one plain-text blob
 * (`file.text()`), so PDFs arrived as binary garbage and chunking had no
 * page/slide/section provenance to anchor extracted propositions to.
 *
 * This module is the repair: one deterministic conversion per source kind —
 * pdfjs text-layer reconstruction for PDFs (reading-order lines, font-size
 * headings), OOXML scraping for PPTX (slides + speaker notes), mammoth for
 * DOCX, Readability + Turndown for HTML — all producing `ParsedSegment`s
 * whose `anchor` the extractor copies onto propositions ("p3", "s5",
 * "sec2"), plus a canonical `[[anchor]] (label)` text form the downstream
 * view regexes back apart.
 *
 * Layering: agent-band pure library (docs/architecture.md §9) — node
 * builtins, npm deps and sibling agent modules only; no server, no store,
 * no model, no network, no globals mutated.
 */

/** One structural segment of a parsed source, with provenance. */
export interface ParsedSegment {
	/** Stable anchor label the extractor will copy onto propositions:
	 *  PDF pages "p3", slide decks "s5", docx/md sections "sec2", else "p3" per PDF page rules. */
	anchor: string;
	/** Human label for UI later: "page 3", "slide 5", "Section: Foobar". */
	label: string;
	/** Provenance numbers when known. */
	page?: number;
	slide?: number;
	/** The segment's text (markdown-ish, clean). */
	text: string;
}

export interface ParsedSource {
	/** Detected kind: "pdf" | "pptx" | "docx" | "html" | "md" | "txt". */
	kind: string;
	/** The full canonical text (segments joined with anchor header lines). */
	text: string;
	segments: ParsedSegment[];
	/** Pages that looked scanned/empty (text density below threshold) — the
	 *  caller may OCR them with a vision model. Empty when none. */
	scannedPages: number[];
}

/** Parse one uploaded file. Throws Error with a clear message on
 *  unparseable/unsupported input. Never logs secrets; console.info allowed. */
export async function parseSource(filePath: string, bytes: Uint8Array): Promise<ParsedSource> {
	const ext = path.extname(filePath).toLowerCase();
	switch (ext) {
		case ".pdf":
			return parsePdf(filePath, bytes);
		case ".pptx":
			return parsePptx(filePath, bytes);
		case ".docx":
			return parseDocx(filePath, bytes);
		case ".html":
		case ".htm":
			return parseHtml(filePath, bytes);
		case ".md":
		case ".markdown":
		case ".txt":
			return parsePlainText(bytes, ext);
		default:
			throw new Error(`Unsupported source type: ${ext}`);
	}
}

// ── canonical text ───────────────────────────────────────────────────────────

/** Canonical text: `[[anchor]] (label)` header line, blank line, body, blank
 *  line — EXACT format, the downstream view regexes `^\[\[(.+?)\]\]` per line
 *  to map anchors back onto propositions. */
function canonicalText(segments: ParsedSegment[]): string {
	return segments.map((s) => `[[${s.anchor}]] (${s.label})\n\n${s.text}\n\n`).join("");
}

/** Text-derived kinds (docx/html/md/txt): no page/slide provenance exists to
 *  attach, so both stay undefined and no scanned-page notion applies. */
function textSource(kind: string, segments: ParsedSegment[]): ParsedSource {
	return { kind, text: canonicalText(segments), segments, scannedPages: [] };
}

function decodeUtf8(bytes: Uint8Array): string {
	return new TextDecoder().decode(bytes); // strips the UTF-8 BOM by default
}

// ── PDF ──────────────────────────────────────────────────────────────────────

/** pdfjs TextItem — the fields line reconstruction needs. Exported because
 *  the RTL/broken-page rules are unit-tested with crafted items (no PDF
 *  file, no pdfjs): segment 23's task 23.3. */
export interface PdfTextItem {
	str: string;
	transform: number[];
	height: number;
	width: number;
}

function isPdfTextItem(it: unknown): it is PdfTextItem {
	if (typeof it !== "object" || it === null) return false;
	const o = it as Record<string, unknown>;
	return (
		typeof o.str === "string" &&
		Array.isArray(o.transform) &&
		typeof o.height === "number" &&
		typeof o.width === "number"
	);
}

export interface PdfLine {
	y: number;
	/** Dominant (max) glyph height on the line — the heading signal. */
	size: number;
	text: string;
}

/** PDF y grows upward; items within this many units of y share a line. */
const LINE_Y_TOLERANCE = 2;
/** Horizontal gap (PDF units) above which a space is inserted between runs. */
const RUN_GAP_THRESHOLD = 1;
/** A heading must beat the page's body median by this ratio. */
const HEADING_SIZE_RATIO = 1.15;
/** Headings are short; a 300-char big line is a title page, not a section. */
const HEADING_MAX_CHARS = 120;
/** Below this the page reads as scanned/empty — the OCR-caller signal. */
const SCANNED_PAGE_MIN_CHARS = 40;
/** Slide decks exported as PDFs are sparse: mean chars/page under this… */
const SLIDE_DECK_MAX_MEAN_CHARS = 350;
/** …across at least this many pages, flips anchors to s<N>. */
const SLIDE_DECK_MIN_PAGES = 5;

// ── bidi + broken text layers (segment 23, language addendum L6) ─────────────

/** The Unicode blocks Arabic (and its presentation forms) live in. */
function isArabicCodePoint(cp: number): boolean {
	return (
		(cp >= 0x0600 && cp <= 0x06ff) || // Arabic
		(cp >= 0x0750 && cp <= 0x077f) || // Arabic Supplement
		(cp >= 0x08a0 && cp <= 0x08ff) || // Arabic Extended-A
		(cp >= 0xfb50 && cp <= 0xfdff) || // Arabic Presentation Forms-A
		(cp >= 0xfe70 && cp <= 0xfeff) // Arabic Presentation Forms-B
	);
}

/**
 * A line's base direction: the majority of its LETTERS are in an Arabic
 * block. Presentation forms count — a PDF's glyph-encoded Arabic is still
 * Arabic, and NFKC folds it to base letters on the way out.
 */
export function lineIsRtl(text: string): boolean {
	let letters = 0;
	let arabic = 0;
	for (const char of text) {
		if (!/\p{L}/u.test(char)) continue;
		letters += 1;
		const cp = char.codePointAt(0) ?? 0;
		if (isArabicCodePoint(cp)) arabic += 1;
	}
	return letters > 0 && arabic * 2 > letters;
}

/** Runs on one line whose boxes overlap by more than half their combined
 *  width: the layer repeats/overlaps glyphs, so the reconstructed order and
 *  the spacing cannot be trusted ("reversed-run" text layers look like
 *  this). */
function runsOverlap(parts: readonly PdfTextItem[]): boolean {
	if (parts.length < 2) return false;
	const left = Math.min(...parts.map((p) => p.transform[4] ?? 0));
	const right = Math.max(...parts.map((p) => (p.transform[4] ?? 0) + p.width));
	const span = right - left;
	const covered = parts.reduce((sum, p) => sum + p.width, 0);
	return span > 0 && covered > span * 1.5;
}

/**
 * Does a page's text layer look untrustworthy even though it has text?
 * Two signals (L6): (a) hardly any letters — the layer is symbol soup, and
 * (b) a majority of its right-to-left lines have overlapping runs, which is
 * how a reversed/scrambled Arabic layer reads after reconstruction.
 * Flagged pages ride the existing `ParsedSource.scannedPages` channel so
 * the UI can offer OCR (`ara`) instead of showing nonsense.
 */
export function pageLooksBroken(items: readonly PdfTextItem[], rawText: string): boolean {
	const compact = rawText.replace(/\s+/gu, "");
	if (compact === "") return false;
	const letters = compact.match(/\p{L}/gu)?.length ?? 0;
	// (a) mostly symbols — same 40-char floor the scanned-page rule uses.
	if (compact.length >= SCANNED_PAGE_MIN_CHARS && letters * 2 < compact.length) return true;
	// (b) overlapping runs on RTL lines.
	const sorted = [...items].sort((a, b) => (b.transform[5] ?? 0) - (a.transform[5] ?? 0));
	const groups: { y: number; parts: PdfTextItem[] }[] = [];
	for (const it of sorted) {
		const y = it.transform[5] ?? 0;
		const group = groups.find((g) => Math.abs(g.y - y) <= LINE_Y_TOLERANCE);
		if (group) group.parts.push(it);
		else groups.push({ y, parts: [it] });
	}
	const rtlLines = groups.filter((g) => lineIsRtl(g.parts.map((p) => p.str).join("")));
	if (rtlLines.length === 0) return false;
	const suspect = rtlLines.filter((g) => runsOverlap(g.parts)).length;
	return suspect * 2 > rtlLines.length;
}

/** Reconstruct reading-order lines: items bucketed by y within tolerance,
 *  lines sorted top→bottom, runs in LOGICAL order inside a line — left→right
 *  for an LTR line (unchanged since M1), right→left for an RTL line whose
 *  letters are majority Arabic (L6; a PDF stores Arabic glyph runs right to
 *  left, so sorting them left to right reverses every word). Extractor order
 *  matters — raw pdfjs item order scrambles sentences and poisons every
 *  downstream chunk. The assembled line is NFKC-normalized so a PDF's
 *  presentation forms (`ﺍﻟﻜﺘﺎﺏ`) become base letters (`الكتاب`) in the
 *  STORED text, not only in search. */
export function pdfLines(items: PdfTextItem[]): PdfLine[] {
	const sorted = [...items].sort(
		(a, b) => (b.transform[5] ?? 0) - (a.transform[5] ?? 0) || (a.transform[4] ?? 0) - (b.transform[4] ?? 0),
	);
	const groups: { y: number; parts: PdfTextItem[] }[] = [];
	for (const it of sorted) {
		const y = it.transform[5] ?? 0;
		const group = groups.find((g) => Math.abs(g.y - y) <= LINE_Y_TOLERANCE);
		if (group) group.parts.push(it);
		else groups.push({ y, parts: [it] });
	}
	return groups.map((g) => {
		const parts = [...g.parts].sort((a, b) => (a.transform[4] ?? 0) - (b.transform[4] ?? 0));
		const rtl = lineIsRtl(parts.map((p) => p.str).join(""));
		const ordered = rtl ? [...parts].reverse() : parts;
		let text = "";
		let prevX = 0;
		let prevWidth = 0;
		for (const p of ordered) {
			const x = p.transform[4] ?? 0;
			if (text !== "") {
				// The visual gap between this run and the one already placed:
				// the previous run is to the RIGHT on an RTL line.
				const gap = rtl ? prevX - (x + p.width) : x - (prevX + prevWidth);
				if (gap > RUN_GAP_THRESHOLD && !text.endsWith(" ") && !p.str.startsWith(" ")) {
					text += " ";
				}
			}
			text += p.str;
			prevX = x;
			prevWidth = p.width;
		}
		return {
			y: g.y,
			size: Math.max(...parts.map((p) => p.height)),
			text: text.normalize("NFKC"),
		};
	});
}

/** Per-page median body font size, weighted by char count — body prose owns
 *  most of the page's characters, so this is the size real text is set in
 *  and the baseline a heading must beat. */
function weightedMedianFontSize(items: PdfTextItem[]): number {
	const sized = items
		.map((it) => ({ size: it.height, weight: it.str.length }))
		.filter((s) => s.weight > 0)
		.sort((a, b) => a.size - b.size);
	const total = sized.reduce((sum, s) => sum + s.weight, 0);
	let cumulative = 0;
	for (const s of sized) {
		cumulative += s.weight;
		if (cumulative * 2 >= total) return s.size;
	}
	return 0;
}

/** A bigger-than-body, short, wordy line is a heading. "Wordy" rejects the
 *  other big short things — page numbers, "3/10", rules of dashes. */
function isHeadingLine(line: PdfLine, bodyMedian: number): boolean {
	if (bodyMedian <= 0 || line.size < bodyMedian * HEADING_SIZE_RATIO) return false;
	const text = line.text.trim();
	if (text === "" || text.length > HEADING_MAX_CHARS) return false;
	const compact = text.replace(/\s+/g, "");
	if (compact === "") return false;
	const alphanumeric = compact.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
	return alphanumeric / compact.length >= 0.5;
}

/** Rejoin words PDF justification split across lines ("infor-\nmation" →
 *  "information") — only alphanumeric fragments, so hyphens that are real
 *  punctuation survive. Without this, keyword search and chunking break on
 *  every wrapped line of a typeset document. */
function dehyphenate(text: string): string {
	return text.replace(/([\p{L}\p{N}])-\n([\p{L}\p{N}])/gu, "$1$2");
}

/** Page → segments. Heading lines start new section drafts (rendered as
 *  markdown `## …` so structure survives); every segment of page N keeps
 *  anchor "p<N>" — page boundaries are always segment boundaries, never
 *  merged across pages, because provenance callers count on it. */
function segmentsFromPage(pageNum: number, lines: PdfLine[], bodyMedian: number, rawText: string): ParsedSegment[] {
	const pageAnchor = `p${pageNum}`;
	if (rawText.trim().length < SCANNED_PAGE_MIN_CHARS) {
		// Scanned stand-in: the caller may OCR and REPLACE this text in place,
		// keeping anchor/label — so the anchor must exist even when empty.
		return [{ anchor: pageAnchor, label: `page ${pageNum}`, page: pageNum, text: "" }];
	}
	const drafts: { heading: string | null; lines: string[] }[] = [];
	let current: { heading: string | null; lines: string[] } | null = null;
	let firstHeading: string | null = null;
	for (const line of lines) {
		if (isHeadingLine(line, bodyMedian)) {
			const heading = line.text.trim();
			if (current) drafts.push(current);
			current = { heading, lines: [] };
			firstHeading ??= heading;
		} else {
			current ??= { heading: null, lines: [] };
			current.lines.push(line.text.trimEnd());
		}
	}
	if (current) drafts.push(current);
	const label = firstHeading === null ? `page ${pageNum}` : `page ${pageNum} · ${firstHeading}`;
	const segments = drafts
		.map((d) => dehyphenate(d.heading === null ? d.lines.join("\n") : `## ${d.heading}\n${d.lines.join("\n")}`).trim())
		.filter((text) => text !== "")
		.map((text): ParsedSegment => ({ anchor: pageAnchor, label, page: pageNum, text }));
	if (segments.length === 0) {
		// Whitespace-only page that still beat the scanned threshold — keep
		// the anchor so the extractor always has a page reference.
		segments.push({ anchor: pageAnchor, label: `page ${pageNum}`, page: pageNum, text: "" });
	}
	return segments;
}

async function parsePdf(filePath: string, bytes: Uint8Array): Promise<ParsedSource> {
	// Same engine/pattern as pdf-ops (legacy build, standard-font data,
	// verbosity 0) but fed the caller's bytes directly — the upload is
	// already in memory, so re-reading the file would be pure waste.
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	// pdfjs may hand the backing buffer to its worker: pass a copy so the
	// caller's bytes stay usable after the parse.
	const task = pdfjs.getDocument({
		data: new Uint8Array(bytes),
		standardFontDataUrl: standardFontsDir(),
		verbosity: 0,
	});
	try {
		const doc = await task.promise;
		const segments: ParsedSegment[] = [];
		const scannedPages: number[] = [];
		let totalChars = 0;
		for (let n = 1; n <= doc.numPages; n++) {
			const page = await doc.getPage(n);
			const content = await page.getTextContent();
			const items = (content.items as unknown[]).filter(isPdfTextItem);
			const rawText = items.map((it) => it.str).join("");
			totalChars += rawText.length;
			const pageSegments = segmentsFromPage(n, pdfLines(items), weightedMedianFontSize(items), rawText);
			segments.push(...pageSegments);
			if (pageSegments[0]?.text === "" || pageLooksBroken(items, rawText)) scannedPages.push(n);
		}
		// Slide decks exported as PDFs are sparse but cited by slide, not
		// page: sparse text across enough pages re-labels every anchor to
		// s<N> ("slide N"), keeping page set at the same number.
		const meanChars = totalChars / Math.max(doc.numPages, 1);
		if (meanChars < SLIDE_DECK_MAX_MEAN_CHARS && doc.numPages >= SLIDE_DECK_MIN_PAGES) {
			for (const seg of segments) {
				if (seg.page === undefined) continue;
				seg.slide = seg.page;
				seg.anchor = `s${seg.page}`;
				seg.label = `slide ${seg.page}`;
			}
		}
		return { kind: "pdf", text: canonicalText(segments), segments, scannedPages };
	} catch (err) {
		const cause = err instanceof Error ? err.message : String(err);
		throw new Error(`Failed to parse PDF "${filePath}": ${cause}`);
	} finally {
		await task.destroy();
	}
}

// ── PPTX ─────────────────────────────────────────────────────────────────────

async function readZipText(zip: JSZip, filePath: string): Promise<string | null> {
	const file = zip.file(filePath);
	return file === null ? null : file.async("text");
}

/** Resolve a .rels Target against the referencing part's directory —
 *  handles the package-root ("/ppt/…") and parent ("../…") forms. */
function resolvePptxPath(baseDir: string, target: string): string {
	if (target.startsWith("/")) return target.slice(1);
	const segments: string[] = [];
	for (const part of `${baseDir}/${target}`.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") segments.pop();
		else segments.push(part);
	}
	return segments.join("/");
}

/** Slide order is a PRESENTATION property, not a filename property:
 *  sldIdLst entry order → r:id → presentation rels Target. Returns null when
 *  any step fails — the caller falls back to numeric filename order. */
async function slidePathsFromPresentation(zip: JSZip): Promise<string[] | null> {
	const presentation = await readZipText(zip, "ppt/presentation.xml");
	if (presentation === null) return null;
	const sldIdLst = /<p:sldIdLst[^>]*>([\s\S]*?)<\/p:sldIdLst>/.exec(presentation);
	const lstBody = sldIdLst?.[1];
	if (sldIdLst === null || lstBody === undefined) return null;
	const rIds = [...lstBody.matchAll(/<p:sldId\b[^>]*>/g)]
		.map((tag) => /r:id\s*=\s*"([^"]+)"/.exec(tag[0])?.[1])
		.filter((id): id is string => id !== undefined);
	if (rIds.length === 0) return null;
	const relsXml = await readZipText(zip, "ppt/_rels/presentation.xml.rels");
	if (relsXml === null) return null;
	const targets = new Map<string, string>();
	for (const rel of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
		const id = /Id\s*=\s*"([^"]+)"/.exec(rel[0])?.[1];
		const target = /Target\s*=\s*"([^"]+)"/.exec(rel[0])?.[1];
		if (id !== undefined && target !== undefined) targets.set(id, target);
	}
	const paths: string[] = [];
	for (const rId of rIds) {
		const target = targets.get(rId);
		if (target === undefined) return null;
		const resolved = resolvePptxPath("ppt", target);
		if (zip.file(resolved) === null) return null;
		paths.push(resolved);
	}
	return paths;
}

async function slidePathsInOrder(zip: JSZip): Promise<string[]> {
	const fromPresentation = await slidePathsFromPresentation(zip);
	if (fromPresentation !== null) return fromPresentation;
	// presentation.xml lost or unresolvable — filename order is the only
	// remaining signal (and it's correct for decks PowerPoint saved).
	console.info("[source-parse] pptx: slide order from presentation.xml unusable — falling back to filename order");
	return Object.keys(zip.files)
		.map((name) => /^ppt\/slides\/slide(\d+)\.xml$/.exec(name))
		.filter((m): m is RegExpExecArray => m !== null)
		.sort((a, b) => Number(a[1]) - Number(b[1]))
		.map((m) => `ppt/slides/slide${m[1]}.xml`);
}

/** Speaker-notes part for a slide: its .rels notesSlide Target first,
 *  sibling-by-number second (for decks saved by tools that skip rels). */
async function findNotesXml(zip: JSZip, slidePath: string): Promise<string | null> {
	const relsPath = `ppt/slides/_rels/${slidePath.replace(/^ppt\/slides\//, "")}.rels`;
	const relsXml = await readZipText(zip, relsPath);
	if (relsXml !== null) {
		for (const rel of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
			const type = /Type\s*=\s*"([^"]+)"/.exec(rel[0])?.[1] ?? "";
			if (!type.endsWith("/notesSlide")) continue;
			const target = /Target\s*=\s*"([^"]+)"/.exec(rel[0])?.[1];
			if (target === undefined) continue;
			const text = await readZipText(zip, resolvePptxPath("ppt/slides", target));
			if (text !== null) return text;
		}
	}
	const number = /slide(\d+)\.xml$/.exec(slidePath)?.[1];
	return number === undefined ? null : readZipText(zip, `ppt/notesSlides/notesSlide${number}.xml`);
}

/** Line-reconstruct slide text: `<a:t>` runs accumulate into the current
 *  line; `<a:br/>` and paragraph ends (`</a:p>`) close one. Empty lines are
 *  spacing noise — dropped. */
function pptxTextLines(xml: string): string[] {
	const lines: string[] = [];
	let current = "";
	for (const m of xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>|<a:br\s*\/?>|<\/a:p>/g)) {
		if (m[0].startsWith("<a:t")) {
			current += decodeXmlEntities(m[1] ?? "");
		} else {
			if (current.trim() !== "") lines.push(current.trim());
			current = "";
		}
	}
	if (current.trim() !== "") lines.push(current.trim());
	return lines;
}

function decodeXmlEntities(s: string): string {
	return s
		.replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
		.replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, "&");
}

async function parsePptx(filePath: string, bytes: Uint8Array): Promise<ParsedSource> {
	let zip: JSZip;
	try {
		zip = await JSZip.loadAsync(bytes);
	} catch (err) {
		const cause = err instanceof Error ? err.message : String(err);
		throw new Error(`Failed to parse PPTX "${filePath}": not a valid zip container — ${cause}`);
	}
	const slidePaths = await slidePathsInOrder(zip);
	if (slidePaths.length === 0) {
		throw new Error(`Failed to parse PPTX "${filePath}": no slides found`);
	}
	const segments: ParsedSegment[] = [];
	for (const [index, slidePath] of slidePaths.entries()) {
		const n = index + 1;
		const slideXml = await readZipText(zip, slidePath);
		if (slideXml === null) {
			throw new Error(`Failed to parse PPTX "${filePath}": missing slide part ${slidePath}`);
		}
		const lines = pptxTextLines(slideXml);
		const title = lines[0] ?? null;
		let text = title === null ? lines.join("\n") : `## ${title}\n${lines.slice(1).join("\n")}`;
		const notesXml = await findNotesXml(zip, slidePath);
		const notes = notesXml === null ? [] : pptxTextLines(notesXml);
		if (notes.length > 0) text += `\n\nNotes:\n${notes.join("\n")}`;
		segments.push({ anchor: `s${n}`, label: `slide ${n}`, slide: n, text: text.trim() });
	}
	return { kind: "pptx", text: canonicalText(segments), segments, scannedPages: [] };
}

// ── DOCX ─────────────────────────────────────────────────────────────────────

async function parseDocx(filePath: string, bytes: Uint8Array): Promise<ParsedSource> {
	let markdown: string;
	try {
		// mammoth's shipped .d.ts predates convertToMarkdown (it exists at
		// runtime, returning the usual { value, messages }) — narrow local
		// signature instead of reaching for `any`.
		const m = mammoth as typeof mammoth & {
			convertToMarkdown(input: { buffer: Buffer }): Promise<{ value: string; messages: unknown[] }>;
		};
		markdown = (await m.convertToMarkdown({ buffer: Buffer.from(bytes) })).value;
	} catch (err) {
		const cause = err instanceof Error ? err.message : String(err);
		throw new Error(`Failed to parse DOCX "${filePath}": ${cause}`);
	}
	return textSource("docx", segmentMarkdown(markdown));
}

// ── HTML ─────────────────────────────────────────────────────────────────────

// Same reader stack as the agent's web tools (tools/web.ts) — one
// HTML→markdown dialect everywhere, not two.
const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });

async function parseHtml(filePath: string, bytes: Uint8Array): Promise<ParsedSource> {
	const html = decodeUtf8(bytes);
	let markdown = "";
	try {
		const { document } = parseHTML(html);
		const article = new Readability(document as unknown as Document).parse();
		if (article?.content) markdown = turndown.turndown(article.content);
	} catch (err) {
		const cause = err instanceof Error ? err.message : String(err);
		throw new Error(`Failed to parse HTML "${filePath}": ${cause}`);
	}
	if (markdown.trim() === "") {
		throw new Error(`Failed to parse HTML "${filePath}": no readable content extracted`);
	}
	return textSource("html", segmentMarkdown(markdown));
}

// ── markdown / plain text ────────────────────────────────────────────────────

const SECTION_HEADING = /^(#{1,3}) (.+?)[ \t]*$/;
const SECTION_LABEL_MAX_CHARS = 60;

/** Split markdown into sections at ATX headings (`^#{1,3} `): each heading
 *  starts a new `sec<N>` segment (1-based); content before the first heading
 *  is `sec0` "Front matter", omitted entirely when empty. Shared by the DOCX,
 *  HTML and MD paths — all three arrive here as markdown, so all three
 *  segment identically. Exported for tests. */
export function segmentMarkdown(md: string): ParsedSegment[] {
	const segments: ParsedSegment[] = [];
	let counter = 0;
	let current: { anchor: string; headingText: string | null; headingLine: string | null; lines: string[] } | null =
		null;
	const flush = (): void => {
		if (current === null) return;
		const { anchor, headingText, headingLine, lines } = current;
		current = null;
		const body = headingLine === null ? lines.join("\n") : `${headingLine}\n${lines.join("\n")}`;
		const text = body.trim();
		if (text === "") return;
		segments.push({
			anchor,
			label: headingText === null ? "Front matter" : `Section: ${headingText.slice(0, SECTION_LABEL_MAX_CHARS)}`,
			text,
		});
	};
	for (const rawLine of md.split("\n")) {
		const heading = SECTION_HEADING.exec(rawLine);
		if (heading !== null) {
			flush();
			counter += 1;
			current = {
				anchor: `sec${counter}`,
				headingText: heading[2] ?? "",
				headingLine: rawLine.trimEnd(),
				lines: [],
			};
		} else {
			current ??= { anchor: "sec0", headingText: null, headingLine: null, lines: [] };
			current.lines.push(rawLine.trimEnd());
		}
	}
	flush();
	return segments;
}

/** md / markdown / txt. A .txt that smuggles ATX headings is treated as
 *  markdown — the structure is there and should be kept. Truly plain text
 *  gets NO invented structure: one anchored segment, so the extractor's
 *  anchor-copying still has something to reference. */
function parsePlainText(bytes: Uint8Array, ext: string): ParsedSource {
	const text = decodeUtf8(bytes);
	if (ext !== ".txt" || /^#{1,3} /m.test(text)) {
		return textSource("md", segmentMarkdown(text));
	}
	return textSource("txt", [{ anchor: "p1", label: "full text", text: text.trim() }]);
}
