/**
 * Segment 23 · task 23.4 — the material routes.
 *
 * Handlers are driven directly (Request in, Response out) exactly as the
 * academic route tests do; the data dir is a temp directory set before the
 * first import.
 *
 * Pinned here: a multipart upload stores + parses by default (`?parse=0`
 * skips it), the detail read returns the parsed segments, the list narrows
 * by course, the search finds a word from the uploaded PDF and the DELETE
 * removes the hit and the directory, POST requires `Idempotency-Key` and a
 * replay writes nothing twice, a 61 MB upload is a 413, and an unsupported
 * MIME is a 415.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-materials-routes-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const academic = await import("../src/server/waffle/academic.ts");
const materialsStore = await import("../src/server/waffle/materials.ts");
const { searchAll } = await import("../src/server/waffle/search.ts");
const materialsRoute = await import("../app/api/waffle/materials/route.ts");
const materialRoute = await import("../app/api/waffle/materials/[id]/route.ts");
const parseRoute = await import("../app/api/waffle/materials/[id]/parse/route.ts");
const courseLanguageRoute = await import("../app/api/waffle/materials/course-language/route.ts");

const BASE = "http://localhost/api/waffle/materials";
const NOW = new Date("2026-11-07T02:00:00.000Z");

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
	fs.rmSync(SETTINGS_FILE, { force: true });
	fs.rmSync(materialsStore.materialsRoot(), { recursive: true, force: true });
}

beforeEach(freshDb);

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function seededCourse(): string {
	const term = academic.createTerm({ name: "Semester 1", now: NOW });
	return academic.createCourse({ termId: term.id, code: "LQAD 2002", title: "Arabic Reading", now: NOW }).id;
}

async function buildPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const page = doc.addPage();
	page.drawText("Chapter One", { x: 72, y: 720, size: 24, font });
	page.drawText("The Arabic textbook opens with a chapter on reading.", { x: 72, y: 680, size: 11, font });
	return await doc.save();
}

function request(
	body: FormData,
	options: { url?: string; key?: string | null } = {},
): Request {
	const headers = new Headers();
	if (options.key !== null) headers.set("Idempotency-Key", options.key ?? "route-key-1");
	return new Request(options.url ?? BASE, { method: "POST", body, headers });
}

async function upload(courseId: string, options: { url?: string; key?: string | null } = {}): Promise<Response> {
	const form = new FormData();
	form.append("courseId", courseId);
	form.append("kind", "book");
	form.append("title", "LQAD 2002");
	form.append("file", new File([new Uint8Array(await buildPdf())], "lqad.pdf", { type: "application/pdf" }));
	return materialsRoute.POST(request(form, options));
}

describe("POST /api/waffle/materials", () => {
	it("stores and parses by default, and the detail read returns the segments", async () => {
		const courseId = seededCourse();
		const response = await upload(courseId);
		assert.equal(response.status, 201);
		const body = (await response.json()) as {
			id: string;
			status: string;
			pages: number | null;
			textPath: string | null;
			filePath: string;
			segments?: unknown;
		};
		assert.equal(body.status, "parsed");
		assert.equal(body.pages, 1);
		assert.ok(body.textPath !== null);
		assert.equal(fs.existsSync(body.filePath), true);

		const detail = await materialRoute.GET(new Request(`${BASE}/${body.id}`), {
			params: Promise.resolve({ id: body.id }),
		});
		assert.equal(detail.status, 200);
		const opened = (await detail.json()) as {
			id: string;
			status: string;
			segments: { anchor: string; label: string; text: string }[];
		};
		assert.equal(opened.id, body.id);
		assert.equal(opened.segments.length, 1);
		assert.equal(opened.segments[0]?.anchor, "p1");
		assert.match(opened.segments[0]?.text ?? "", /Chapter One/u);

		const list = await materialsRoute.GET(
			new Request(`${BASE}?courseId=${encodeURIComponent(courseId)}`),
		);
		const rows = (await list.json()) as { id: string }[];
		assert.deepEqual(
			rows.map((row) => row.id),
			[body.id],
		);
	});

	it("skips the parse with ?parse=0 and re-parses through the parse route", async () => {
		const courseId = seededCourse();
		const response = await upload(courseId, { url: `${BASE}?parse=0` });
		const body = (await response.json()) as { id: string; status: string };
		assert.equal(body.status, "uploaded");

		const parsed = await parseRoute.POST(new Request(`${BASE}/${body.id}/parse`, { method: "POST" }), {
			params: Promise.resolve({ id: body.id }),
		});
		assert.equal(parsed.status, 200);
		assert.equal(((await parsed.json()) as { status: string }).status, "parsed");
	});

	it("finds the uploaded text through searchAll and groups it per material", async () => {
		const courseId = seededCourse();
		const created = (await (await upload(courseId)).json()) as { id: string };
		const results = await searchAll("textbook", "keyword");
		assert.deepEqual(results.results, [], "a material segment is not a drawer hit");
		assert.equal(results.materials.length, 1);
		assert.equal(results.materials[0]?.materialId, created.id);
		assert.equal(results.materials[0]?.anchor, "p1");
		assert.equal(results.materials[0]?.materialTitle, "LQAD 2002");
		assert.equal(results.materials[0]?.kind, "book");
		assert.equal(results.materials[0]?.matchCount, 1);
		assert.match(results.materials[0]?.snippet ?? "", /textbook/u);
	});

	it("folds many matching segments into ONE material hit, at most three", async () => {
		const courseId = seededCourse();
		const doc = await PDFDocument.create();
		const font = await doc.embedFont(StandardFonts.Helvetica);
		for (let page = 1; page <= 5; page += 1) {
			const sheet = doc.addPage();
			sheet.drawText(`Page ${page} mentions the textbook clearly and at length.`, { x: 72, y: 700, size: 11, font });
		}
		const bytes = await doc.save();
		const form = new FormData();
		form.append("courseId", courseId);
		form.append("kind", "book");
		form.append("title", "Long book");
		form.append("file", new File([new Uint8Array(bytes)], "long.pdf", { type: "application/pdf" }));
		const created = (await (await materialsRoute.POST(request(form, { key: "long" }))).json()) as {
			id: string;
			pages: number;
		};
		assert.equal(created.pages, 5);

		const results = await searchAll("textbook", "keyword");
		assert.equal(results.materials.length, 1, "one row per material");
		assert.equal(results.materials[0]?.materialId, created.id);
		assert.equal(results.materials[0]?.matchCount, 3, "at most three segment hits");
		assert.match(results.materials[0]?.label ?? "", /(page|slide) \d+/u, "the anchor label is kept");
	});

	it("requires the course and the idempotency key", async () => {
		const noKey = await upload(seededCourse(), { key: null });
		assert.equal(noKey.status, 400);

		const form = new FormData();
		form.append("kind", "book");
		form.append("title", "No course");
		form.append("file", new File([new Uint8Array(await buildPdf())], "x.pdf", { type: "application/pdf" }));
		const missingCourse = await materialsRoute.POST(request(form));
		assert.equal(missingCourse.status, 400);
	});

	it("replays the same Idempotency-Key without writing a second material", async () => {
		const courseId = seededCourse();
		const first = (await (await upload(courseId, { key: "same-key" })).json()) as { id: string };
		const second = (await (await upload(courseId, { key: "same-key" })).json()) as { id: string };
		assert.equal(second.id, first.id);
		assert.equal(materialsStore.listMaterials(courseId).length, 1);
	});
});

describe("caps and types", () => {
	it("rejects a 61 MB upload with 413 without buffering it", async () => {
		const courseId = seededCourse();
		const file = new File([new Uint8Array(8)], "big.pdf", { type: "application/pdf" });
		Object.defineProperty(file, "size", { value: 61 * 1024 * 1024 });
		const form = new FormData();
		form.append("courseId", courseId);
		form.append("kind", "book");
		form.append("title", "Too big");
		form.append("file", file);
		const fake = {
			url: BASE,
			headers: new Headers({ "Idempotency-Key": "big" }),
			formData: async () => form,
		} as unknown as Request;
		const response = await materialsRoute.POST(fake);
		assert.equal(response.status, 413);
		assert.match(((await response.json()) as { error: string }).error, /too large/u);
	});

	it("accepts a supported extension when the browser sends no MIME", async () => {
		const courseId = seededCourse();
		const form = new FormData();
		form.append("courseId", courseId);
		form.append("kind", "notes");
		form.append("title", "Week 1");
		form.append("file", new File(["# Hello\n\nSome notes."], "week1.md", { type: "" }));
		const response = await materialsRoute.POST(request(form, { key: "no-mime" }));
		assert.equal(response.status, 201);
		assert.equal(((await response.json()) as { status: string }).status, "parsed");
	});

	it("rejects an unsupported MIME with 415", async () => {
		const courseId = seededCourse();
		const form = new FormData();
		form.append("courseId", courseId);
		form.append("kind", "book");
		form.append("title", "Zip");
		form.append("file", new File([new Uint8Array(4)], "x.zip", { type: "application/zip" }));
		const response = await materialsRoute.POST(request(form));
		assert.equal(response.status, 415);
		assert.match(((await response.json()) as { error: string }).error, /unsupported material type/u);
	});
});

describe("PATCH /api/waffle/materials/course-language", () => {
	it("sets courses.language and a later upload inherits it", async () => {
		const courseId = seededCourse();
		const response = await courseLanguageRoute.PATCH(
			new Request(`${BASE}/course-language`, {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ courseId, language: "ar" }),
			}),
		);
		assert.equal(response.status, 200);
		assert.equal(((await response.json()) as { language: string | null }).language, "ar");
		assert.equal(academic.getCourse(courseId)?.language, "ar");

		const uploaded = (await (await upload(courseId, { key: "inherit" })).json()) as {
			language: string | null;
		};
		assert.equal(uploaded.language, "ar", "a new material inherits the course language");
	});

	it("clears the language with null and refuses an unknown one", async () => {
		const courseId = seededCourse();
		const cleared = await courseLanguageRoute.PATCH(
			new Request(`${BASE}/course-language`, {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ courseId, language: null }),
			}),
		);
		assert.equal(cleared.status, 200);
		assert.equal(academic.getCourse(courseId)?.language, null);

		const bad = await courseLanguageRoute.PATCH(
			new Request(`${BASE}/course-language`, {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ courseId, language: "fr" }),
			}),
		);
		assert.equal(bad.status, 400);
	});
});

describe("DELETE /api/waffle/materials/:id", () => {
	it("removes the material, its directory and its search hits", async () => {
		const courseId = seededCourse();
		const created = (await (await upload(courseId)).json()) as { id: string };
		assert.equal((await searchAll("textbook", "keyword")).materials.length, 1);

		const response = await materialRoute.DELETE(new Request(`${BASE}/${created.id}`, { method: "DELETE" }), {
			params: Promise.resolve({ id: created.id }),
		});
		assert.equal(response.status, 200);
		assert.equal(materialsStore.getMaterial(created.id), null);
		assert.equal(fs.existsSync(materialsStore.materialDir(created.id)), false);
		assert.equal((await searchAll("textbook", "keyword")).materials.length, 0);

		const gone = await materialRoute.GET(new Request(`${BASE}/${created.id}`), {
			params: Promise.resolve({ id: created.id }),
		});
		assert.equal(gone.status, 404);
	});

	it("is a 404 for an unknown material", async () => {
		const response = await materialRoute.DELETE(new Request(`${BASE}/nope`, { method: "DELETE" }), {
			params: Promise.resolve({ id: "nope" }),
		});
		assert.equal(response.status, 404);
		const parse = await parseRoute.POST(new Request(`${BASE}/nope/parse`, { method: "POST" }), {
			params: Promise.resolve({ id: "nope" }),
		});
		assert.equal(parse.status, 404);
		assert.equal(
			(waffleDb().prepare("SELECT COUNT(*) AS n FROM materials").get() as { n: number }).n,
			0,
		);
	});
});
