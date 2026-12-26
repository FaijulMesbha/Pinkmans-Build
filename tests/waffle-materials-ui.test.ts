/**
 * Segment 23 · task 23.5 — the course Materials tab, and 23.6's material
 * group in the search results.
 *
 * Presentational pins, no DOM: the rows (kind, pages, language, status), the
 * upload payload builder, the fixed Teach-this message, the course language
 * selector's PATCH, the read-only viewer's anchor focus, and the search
 * result group ("page 42 · 3 matches").
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Course, Material, MaterialSearchHit, MaterialSegment } from "../src/core/waffle/types.ts";
import {
	CourseLanguageSelect,
	MaterialsPanel,
	MaterialViewer,
	buildMaterialUploadForm,
	languageLabel,
	materialKindLabel,
	materialMetaLine,
	materialStatusLabel,
	teachThisMessage,
	setCourseLanguage,
	type MaterialDetail,
} from "../components/waffle/academic/materials-tab.tsx";
import {
	SearchResults,
	materialLocation as searchMaterialLocation,
	type GroupedSearchResponse,
} from "../components/waffle/search-results.tsx";
import { ACADEMIC_TABS, CoursePage } from "../components/waffle/academic/course-page.tsx";

const render = (element: React.ReactElement): string => renderToStaticMarkup(element);

function material(over: Partial<Material> = {}): Material {
	return {
		id: "m-1",
		courseId: "c-1",
		kind: "book",
		title: "LQAD 2002",
		language: "ar",
		originalName: "lqad.pdf",
		filePath: "/tmp/waffle/data/materials/m-1/original.pdf",
		textPath: "/tmp/waffle/data/materials/m-1/text.md",
		bytes: 1024,
		pages: 42,
		status: "parsed",
		parseError: null,
		createdAt: "2026-11-07T02:00:00.000Z",
		updatedAt: "2026-11-07T02:00:00.000Z",
		...over,
	};
}

function course(over: Partial<Course> = {}): Course {
	return {
		id: "c-1",
		termId: "t-1",
		code: "LQAD 2002",
		title: "Arabic Reading",
		instructor: "Ustaz",
		credits: 3,
		color: null,
		notes: null,
		language: "ar",
		archivedAt: null,
		createdAt: "2026-11-01T00:00:00.000Z",
		...over,
	};
}

function segment(over: Partial<MaterialSegment> = {}): MaterialSegment {
	return {
		id: "s-1",
		materialId: "m-1",
		ord: 1,
		anchor: "p42",
		label: "page 42",
		page: 42,
		text: "الفصل الثاني",
		...over,
	};
}

function detail(over: Partial<MaterialDetail> = {}): MaterialDetail {
	return { ...material(), segments: [segment()], ...over };
}

describe("materials tab — rows and status", () => {
	it("renders one row per material with kind, pages, language and status", () => {
		const html = render(
			React.createElement(MaterialsPanel, {
				courseId: "c-1",
				courseLanguage: "ar",
				materials: [
					material(),
					material({
						id: "m-2",
						kind: "slides",
						title: "Minggu 1",
						language: "ms",
						pages: 12,
						status: "uploaded",
						textPath: null,
					}),
				],
			}),
		);
		assert.equal(html.match(/data-testid="material-row"/gu)?.length, 2);
		assert.match(html, /data-kind="book"/u);
		assert.match(html, /data-kind="slides"/u);
		assert.match(html, /42 pages · Arabic · parsed/u);
		assert.match(html, /12 pages · Bahasa Melayu · uploaded/u);
		assert.match(html, /Teach this/u);
		// An unparsed material cannot start a lesson yet.
		assert.match(html, /data-testid="material-teach"[^>]*disabled/u);
	});

	it("shows a failed parse's message and offers Parse again", () => {
		const failed = material({ status: "failed", parseError: "Failed to parse PDF: bad xref", textPath: null });
		assert.equal(materialStatusLabel(failed), "failed — Failed to parse PDF: bad xref");
		const html = render(
			React.createElement(MaterialsPanel, {
				courseId: "c-1",
				materials: [failed],
				onReparse: () => {},
			}),
		);
		assert.match(html, /data-status="failed"/u);
		assert.match(html, /Failed to parse PDF: bad xref/u);
		assert.match(html, /data-testid="material-reparse"/u);
		assert.match(html, /Parse again/u);
	});

	it("renders the quiet empty state", () => {
		const html = render(React.createElement(MaterialsPanel, { courseId: "c-1", materials: [] }));
		assert.match(html, /No material yet/u);
	});

	it("labels the kinds and languages", () => {
		assert.equal(materialKindLabel("study_plan"), "Study plan");
		assert.equal(materialKindLabel("book"), "Book");
		assert.equal(languageLabel("ar"), "Arabic");
		assert.equal(languageLabel(null), "No language");
		assert.equal(materialMetaLine(material({ pages: 1, status: "parsed" })), "1 page · Arabic · parsed");
	});
});

describe("materials tab — upload payload", () => {
	it("builds the multipart body with the course, kind, language and file", () => {
		const file = new File(["%PDF-1.4"], "lqad.pdf", { type: "application/pdf" });
		const form = buildMaterialUploadForm("c-1", { file, kind: "book", language: "ar", title: "" });
		assert.equal(form.get("courseId"), "c-1");
		assert.equal(form.get("kind"), "book");
		assert.equal(form.get("language"), "ar");
		assert.equal(form.get("title"), "lqad", "a blank title defaults to the file name without its extension");
		assert.deepEqual(form.get("file"), file);
	});

	it("keeps an explicit title and omits a null language", () => {
		const file = new File(["# notes"], "week1.md", { type: "text/markdown" });
		const form = buildMaterialUploadForm("c-1", {
			file,
			kind: "notes",
			language: null,
			title: " Week 1 notes ",
		});
		assert.equal(form.get("title"), "Week 1 notes");
		assert.equal(form.get("language"), null);
	});
});

describe("materials tab — Teach this", () => {
	it("composes the fixed message with title, course, language and the absolute text path", () => {
		const message = teachThisMessage({ material: material(), course: course() });
		assert.match(message, /LQAD 2002/u);
		assert.match(message, /LQAD 2002 — Arabic Reading/u);
		assert.match(message, /Arabic/u);
		assert.match(message, /\/tmp\/waffle\/data\/materials\/m-1\/text\.md/u);
		assert.match(message, /Ask the learner which chapter\/page to start with; read the file yourself/u);
	});

	it("is stable for the same material (fixed instruction, not generated prose)", () => {
		const first = teachThisMessage({ material: material(), course: course() });
		const second = teachThisMessage({ material: material(), course: course() });
		assert.equal(first, second);
	});
});

describe("course language selector", () => {
	function fakeFetch(capture: { url?: string; init?: RequestInit }, body: unknown = course({ language: "ar" })) {
		return (async (url: string | URL | Request, init?: RequestInit) => {
			capture.url = String(url);
			capture.init = init;
			return new Response(JSON.stringify(body), { status: 200 });
		}) as unknown as typeof fetch;
	}

	it("PATCHes the course language through the materials endpoint", async () => {
		const capture: { url?: string; init?: RequestInit } = {};
		const updated = await setCourseLanguage(fakeFetch(capture), "c-1", "ms");
		assert.equal(capture.url, "/api/waffle/materials/course-language");
		assert.equal(capture.init?.method, "PATCH");
		assert.equal(new Headers(capture.init?.headers).get("content-type"), "application/json");
		assert.ok((new Headers(capture.init?.headers).get("Idempotency-Key") ?? "").length > 0);
		assert.deepEqual(JSON.parse(String(capture.init?.body)), { courseId: "c-1", language: "ms" });
		assert.equal(updated?.language, "ar");
	});

	it("sends null to clear the language and reports failure honestly", async () => {
		const capture: { url?: string; init?: RequestInit } = {};
		await setCourseLanguage(fakeFetch(capture), "c-1", null);
		assert.deepEqual(JSON.parse(String(capture.init?.body)), { courseId: "c-1", language: null });

		const failing = (async () => new Response("nope", { status: 400 })) as unknown as typeof fetch;
		assert.equal(await setCourseLanguage(failing, "c-1", "ar"), null);
	});

	it("renders the selector on the course header", () => {
		const html = render(
			React.createElement(CourseLanguageSelect, { course: course(), onChange: () => {} }),
		);
		assert.match(html, /data-testid="course-language"/u);
		assert.match(html, /<option value="ar" selected="">Arabic<\/option>/u);
		assert.match(html, /Bahasa Melayu/u);
	});

	it("adds the Materials tab to the course page and shows the selector when wired", () => {
		assert.deepEqual(
			ACADEMIC_TABS.map((tab) => tab.id),
			["assignments", "readings", "schedule", "lectures", "grade", "materials"],
		);
		const html = render(
			React.createElement(CoursePage, {
				course: course(),
				term: null,
				initialTab: "materials",
				onLanguageChange: () => {},
			}),
		);
		assert.match(html, /data-testid="tab-materials"/u);
		assert.match(html, />Materials</u);
		assert.match(html, /data-testid="course-language"/u);
	});
});

describe("material viewer", () => {
	it("reads the stored segments and focuses the requested anchor", () => {
		const html = render(
			React.createElement(MaterialViewer, {
				detail: detail({
					segments: [
						segment({ id: "s1", anchor: "p41", label: "page 41", page: 41, text: "المقدمة" }),
						segment({ id: "s2", anchor: "p42", label: "page 42 · text layer may be broken — OCR this page", page: 42 }),
					],
				}),
				focusAnchor: "p42",
			}),
		);
		assert.match(html, /data-testid="material-segment"/u);
		assert.match(html, /data-anchor="p42" data-focused="true"/u);
		assert.match(html, /data-anchor="p41" data-focused="false"/u);
		assert.match(html, /text layer may be broken — OCR this page/u);
		assert.match(html, /dir="auto"/u, "the segment prose is bidi-safe");
	});
});

describe("search results — the material group", () => {
	function hit(over: Partial<MaterialSearchHit> = {}): MaterialSearchHit {
		return {
			id: "material_segment:m-1",
			materialId: "m-1",
			materialTitle: "LQAD 2002",
			courseId: "c-1",
			kind: "book",
			language: "ar",
			anchor: "p42",
			label: "page 42",
			snippet: "الفصل الثاني يبدأ هنا",
			score: 0.4,
			matchCount: 3,
			updatedAt: "2026-11-07T02:00:00.000Z",
			...over,
		};
	}

	const response = (materials: MaterialSearchHit[]): GroupedSearchResponse => ({
		mode: "keyword",
		semanticAvailable: true,
		tasks: [],
		entries: [],
		academic: [],
		materials,
	});

	it("renders one row per material with 'page 42 · 3 matches'", () => {
		assert.equal(searchMaterialLocation(hit()), "page 42 · 3 matches");
		assert.equal(searchMaterialLocation(hit({ matchCount: 1 })), "page 42 · 1 match");
		const html = render(
			React.createElement(SearchResults, {
				response: response([hit(), hit({ id: "material_segment:m-2", materialId: "m-2", matchCount: 1 })]),
				query: "الفصل",
				onSelect: () => {},
			}),
		);
		assert.match(html, /data-testid="search-group-materials"/u);
		assert.equal(html.match(/data-testid="search-material-hit"/gu)?.length, 2);
		assert.match(html, /page 42 · 3 matches/u);
		assert.match(html, /page 42 · 1 match/u);
		assert.match(html, /data-testid="search-material-hit-title"[^>]*dir="auto"/u);
	});

	it("keeps the drawer hits grouped as before when there are no materials", () => {
		const html = render(
			React.createElement(SearchResults, {
				response: { ...response([]), materials: undefined },
				query: "nothing",
				onSelect: () => {},
			}),
		);
		assert.match(html, /nothing yet/u);
		assert.doesNotMatch(html, /search-group-materials/u);
	});
});
