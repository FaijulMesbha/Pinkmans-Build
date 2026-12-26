/**
 * Segment 25 · task 25.3 — the study-plan routes.
 *
 * Handlers are driven directly (Request in, Response out), exactly as the
 * academic and material route tests do; the data dir is a temp directory set
 * before the first import.
 *
 * Pinned here: the multipart upload returns an UNCONFIRMED preview (no
 * assessment exists yet), the list narrows by course, the detail read is the
 * editable preview, one row is PATCHed, confirm creates the assessments (the
 * grade route then shows them with their dates and weights) plus the reading
 * and the task, a second confirm creates NOTHING twice, the upload's DELETE
 * removes the preview but leaves the created records, and both POSTs require
 * `Idempotency-Key`.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-study-plan-routes-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { subscribe } = await import("../src/core/events.ts");
const academic = await import("../src/server/waffle/academic.ts");
const materials = await import("../src/server/waffle/materials.ts");
const studyPlan = await import("../src/server/waffle/study-plan.ts");
const listRoute = await import("../app/api/waffle/academic/study-plan/route.ts");
const planRoute = await import("../app/api/waffle/academic/study-plan/[id]/route.ts");
const confirmRoute = await import("../app/api/waffle/academic/study-plan/[id]/confirm/route.ts");
const gradeRoute = await import("../app/api/waffle/academic/grade/[courseId]/route.ts");

const NOW = new Date("2026-08-03T00:00:00.000Z"); // Monday, 08:00 in Kuala Lumpur
const BASE = "http://localhost/api/waffle/academic/study-plan";

const SYLLABUS = `# LQAD 2002 — Study plan

Week 1 — Course introduction
Assignment 1 — 20 November 2026 — 20%
Quiz 1 | Week 3 | 15%
Read pages 12-20
Week 2 — 10%
Assignment 2 — 2026 — 2026 pages`;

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

function seedCourse(): string {
	const term = academic.createTerm({ name: "Semester 1", startDate: "2026-08-03", now: NOW });
	return academic.createCourse({
		termId: term.id,
		code: "LQAD 2002",
		title: "Arabic Reading",
		now: NOW,
	}).id;
}

let keyCounter = 0;

function multipart(
	courseId: string | null,
	options: {
		text?: string;
		filename?: string;
		mime?: string;
		title?: string;
		url?: string;
		key?: string | null;
	} = {},
): Request {
	const form = new FormData();
	if (courseId !== null) form.append("courseId", courseId);
	if (options.title !== undefined) form.append("title", options.title);
	form.append(
		"file",
		new File([options.text ?? SYLLABUS], options.filename ?? "syllabus.md", {
			type: options.mime ?? "text/markdown",
		}),
	);
	const headers = new Headers();
	if (options.key !== null) headers.set("Idempotency-Key", options.key ?? `upload-${keyCounter++}`);
	headers.set("x-lh-device-id", "device-study-plan");
	return new Request(options.url ?? BASE, { method: "POST", body: form, headers });
}

async function upload(courseId: string | null, options: Parameters<typeof multipart>[1] = {}) {
	const response = await listRoute.POST(multipart(courseId, options));
	return response;
}

function jsonRequest(method: string, url: string, body?: unknown, key?: string | null): Request {
	const headers: Record<string, string> = { "x-lh-device-id": "device-study-plan" };
	if (key !== null) headers["Idempotency-Key"] = key ?? `confirm-${keyCounter++}`;
	if (body !== undefined) headers["content-type"] = "application/json";
	return new Request(url, {
		method,
		headers,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

function withId(id: string): { params: Promise<{ id: string }> } {
	return { params: Promise.resolve({ id }) };
}

type PlanItem = Awaited<ReturnType<typeof studyPlan.getStudyPlan>> extends infer D
	? D extends { items: (infer I)[] }
		? I
		: never
	: never;

interface UploadBody {
	plan: { id: string; kind: string; status: string; courseId: string | null };
	items: PlanItem[];
}

function count(table: "assessments" | "readings" | "tasks" | "study_plan_items"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

async function seedPlan(courseId: string): Promise<UploadBody> {
	const response = await upload(courseId);
	assert.equal(response.status, 201);
	return (await response.json()) as UploadBody;
}

function itemNamed(body: UploadBody, title: string): PlanItem {
	const item = body.items.find((entry) => entry.title === title);
	assert.ok(item, `no preview row titled ${title}: ${body.items.map((entry) => entry.title).join(" | ")}`);
	return item;
}

function listen(): { events: ServerEvent[]; off: () => void } {
	const events: ServerEvent[] = [];
	const off = subscribe((event) => events.push(event));
	return { events, off };
}

describe("POST /api/waffle/academic/study-plan — upload + extract", () => {
	it("requires Idempotency-Key", async () => {
		const courseId = seedCourse();
		const response = await upload(courseId, { key: null });
		assert.equal(response.status, 400);
		assert.match(((await response.json()) as { error: string }).error, /Idempotency-Key/);
	});

	it("stores the upload as a study_plan material and returns an unconfirmed preview", async () => {
		const courseId = seedCourse();
		const body = await seedPlan(courseId);
		assert.equal(body.plan.kind, "study_plan");
		assert.equal(body.plan.status, "parsed");
		assert.equal(body.plan.courseId, courseId);
		assert.equal(body.items.length, 6);
		assert.equal(count("assessments"), 0, "upload must never create an assessment");
		assert.equal(count("readings"), 0);
		assert.equal(count("tasks"), 0);
		for (const item of body.items) assert.equal(item.createdEntityId, null);

		const assignment = itemNamed(body, "Assignment 1");
		assert.equal(assignment.kind, "assessment");
		assert.equal(assignment.weightPct, 20);
		assert.equal(assignment.dueAt, "2026-11-19T16:00:00.000Z");
		assert.equal(assignment.confidence, "high");

		const low = itemNamed(body, "Assignment 2 — 2026 — 2026 pages");
		assert.equal(low.confidence, "low");
		assert.equal(low.dueAt, null);
	});

	it("rejects a missing/unknown course and an unsupported file type", async () => {
		const courseId = seedCourse();
		const missing = await upload(null);
		assert.equal(missing.status, 400);

		const unknown = await upload("nope");
		assert.equal(unknown.status, 404);

		const unsupported = await upload(courseId, {
			filename: "plan.zip",
			mime: "application/zip",
			text: "not a plan",
		});
		assert.equal(unsupported.status, 415);
	});

	it("replays the same upload for a repeated key (one plan, one preview)", async () => {
		const courseId = seedCourse();
		const first = await upload(courseId, { key: "same-upload" });
		const second = await upload(courseId, { key: "same-upload" });
		assert.equal(second.status, 201);
		const a = (await first.json()) as UploadBody;
		const b = (await second.json()) as UploadBody;
		assert.equal(b.plan.id, a.plan.id);
		assert.equal(b.items.length, a.items.length);
		assert.equal((await listRoute.GET(new Request(BASE))).status, 200);
		const list = (await (await listRoute.GET(new Request(`${BASE}?courseId=${courseId}`))).json()) as {
			id: string;
			itemCount: number;
			createdCount: number;
		}[];
		assert.equal(list.length, 1);
		assert.equal(list[0]?.itemCount, 6);
		assert.equal(list[0]?.createdCount, 0);
	});

	it("lists only the requested course's plans", async () => {
		const term = academic.createTerm({ name: "Semester 1", startDate: "2026-08-03", now: NOW });
		const first = academic.createCourse({ termId: term.id, code: "A", title: "A", now: NOW }).id;
		const second = academic.createCourse({ termId: term.id, code: "B", title: "B", now: NOW }).id;
		await seedPlan(first);
		await seedPlan(second);
		const list = (await (
			await listRoute.GET(new Request(`${BASE}?courseId=${first}`))
		).json()) as { courseId: string }[];
		assert.equal(list.length, 1);
		assert.equal(list[0]?.courseId, first);
	});
});

describe("GET/PATCH/DELETE /api/waffle/academic/study-plan/:id", () => {
	it("returns the editable preview and 404s an unknown id", async () => {
		const courseId = seedCourse();
		const created = await seedPlan(courseId);
		const response = await planRoute.GET(new Request(`${BASE}/${created.plan.id}`), withId(created.plan.id));
		assert.equal(response.status, 200);
		const detail = (await response.json()) as UploadBody;
		assert.equal(detail.items.length, 6);

		const missing = await planRoute.GET(new Request(`${BASE}/nope`), withId("nope"));
		assert.equal(missing.status, 404);
	});

	it("PATCHes one row's title, date, weight and kind", async () => {
		const courseId = seedCourse();
		const created = await seedPlan(courseId);
		const quiz = itemNamed(created, "Quiz 1");
		const response = await planRoute.PATCH(
			jsonRequest("PATCH", `${BASE}/${created.plan.id}`, {
				itemId: quiz.id,
				title: "Quiz 1 (moved)",
				dueAt: "2026-08-20",
				weightPct: 25,
				kind: "assessment",
			}),
			withId(created.plan.id),
		);
		assert.equal(response.status, 200);
		const updated = (await response.json()) as PlanItem;
		assert.equal(updated.title, "Quiz 1 (moved)");
		assert.equal(updated.dueAt, "2026-08-19T16:00:00.000Z", "a local date is stored at local midnight");
		assert.equal(updated.weightPct, 25);

		const reread = (await (
			await planRoute.GET(new Request(`${BASE}/${created.plan.id}`), withId(created.plan.id))
		).json()) as UploadBody;
		assert.equal(itemNamed(reread, "Quiz 1 (moved)").weightPct, 25);
	});

	it("rejects an empty patch and an unknown row", async () => {
		const courseId = seedCourse();
		const created = await seedPlan(courseId);
		const empty = await planRoute.PATCH(
			jsonRequest("PATCH", `${BASE}/${created.plan.id}`, { itemId: "x" }),
			withId(created.plan.id),
		);
		assert.equal(empty.status, 400);
		const unknown = await planRoute.PATCH(
			jsonRequest("PATCH", `${BASE}/${created.plan.id}`, { itemId: "nope", title: "x" }),
			withId(created.plan.id),
		);
		assert.equal(unknown.status, 404);
	});
});

describe("POST /:id/confirm — records, weights and the re-confirm", () => {
	it("requires Idempotency-Key and a non-empty itemIds array", async () => {
		const courseId = seedCourse();
		const created = await seedPlan(courseId);
		const noKey = await confirmRoute.POST(
			jsonRequest("POST", `${BASE}/${created.plan.id}/confirm`, { itemIds: [] }, null),
			withId(created.plan.id),
		);
		assert.equal(noKey.status, 400);
		assert.match(((await noKey.json()) as { error: string }).error, /Idempotency-Key/);

		const empty = await confirmRoute.POST(
			jsonRequest("POST", `${BASE}/${created.plan.id}/confirm`, { itemIds: [] }),
			withId(created.plan.id),
		);
		assert.equal(empty.status, 400);
	});

	it("creates the selected assessments through the academic store, with dates and weights", async () => {
		const courseId = seedCourse();
		const created = await seedPlan(courseId);
		const assignment = itemNamed(created, "Assignment 1");
		const quiz = itemNamed(created, "Quiz 1");
		const listener = listen();
		const response = await confirmRoute.POST(
			jsonRequest("POST", `${BASE}/${created.plan.id}/confirm`, {
				itemIds: [assignment.id, quiz.id],
			}),
			withId(created.plan.id),
		);
		listener.off();
		assert.equal(response.status, 200);
		const result = (await response.json()) as { created: number; skipped: number; items: PlanItem[] };
		assert.equal(result.created, 2);
		assert.equal(result.skipped, 0);
		assert.equal(result.items.filter((item) => item.createdEntityId !== null).length, 2);

		const assessments = academic.listAssessments({ courseId });
		assert.equal(assessments.length, 2);
		const first = assessments.find((entry) => entry.title === "Assignment 1");
		assert.equal(first?.weightPct, 20);
		assert.equal(first?.dueAt, "2026-11-19T16:00:00.000Z");
		assert.equal(first?.kind, "assignment");
		const second = assessments.find((entry) => entry.title === "Quiz 1");
		assert.equal(second?.weightPct, 15);
		assert.equal(second?.kind, "quiz");

		// The course grade surface sees the same rows (the grades table).
		const gradeResponse = await gradeRoute.GET(new Request(`${BASE}/x`), {
			params: Promise.resolve({ courseId }),
		});
		assert.equal(gradeResponse.status, 200);
		const grade = (await gradeResponse.json()) as { assessments: { title: string }[] };
		assert.deepEqual(grade.assessments.map((entry) => entry.title).sort(), ["Assignment 1", "Quiz 1"]);

		assert.ok(
			listener.events.some((event) => event.type === "waffle-changed"),
			"the batch notifies the clients once",
		);
	});

	it("a second confirm creates nothing twice (skip on created_entity_id)", async () => {
		const courseId = seedCourse();
		const created = await seedPlan(courseId);
		const ids = [itemNamed(created, "Assignment 1").id, itemNamed(created, "Quiz 1").id];
		await confirmRoute.POST(
			jsonRequest("POST", `${BASE}/${created.plan.id}/confirm`, { itemIds: ids }),
			withId(created.plan.id),
		);
		assert.equal(count("assessments"), 2);

		const again = await confirmRoute.POST(
			jsonRequest("POST", `${BASE}/${created.plan.id}/confirm`, { itemIds: ids }),
			withId(created.plan.id),
		);
		assert.equal(again.status, 200);
		const result = (await again.json()) as { created: number; skipped: number };
		assert.equal(result.created, 0);
		assert.equal(result.skipped, 2);
		assert.equal(count("assessments"), 2, "re-confirm must not duplicate");
	});

	it("creates readings and tasks from their rows too", async () => {
		const courseId = seedCourse();
		const created = await seedPlan(courseId);
		const reading = itemNamed(created, "Read pages 12-20");
		const task = itemNamed(created, "Week 2");
		const response = await confirmRoute.POST(
			jsonRequest("POST", `${BASE}/${created.plan.id}/confirm`, {
				itemIds: [reading.id, task.id],
			}),
			withId(created.plan.id),
		);
		assert.equal(response.status, 200);
		assert.equal(academic.listReadings({ courseId }).length, 1);
		assert.equal(academic.listReadings({ courseId })[0]?.title, "Read pages 12-20");
		const tasks = waffleDb()
			.prepare("SELECT title FROM tasks ORDER BY title")
			.all() as unknown as { title: string }[];
		assert.ok(tasks.some((row) => row.title === "Week 2"));
	});
});

describe("DELETE /:id — the upload's preview goes, the created records stay", () => {
	it("removes the plan and its rows but not the confirmed assessments", async () => {
		const courseId = seedCourse();
		const created = await seedPlan(courseId);
		const assignment = itemNamed(created, "Assignment 1");
		await confirmRoute.POST(
			jsonRequest("POST", `${BASE}/${created.plan.id}/confirm`, { itemIds: [assignment.id] }),
			withId(created.plan.id),
		);
		assert.equal(count("assessments"), 1);

		const response = await planRoute.DELETE(
			new Request(`${BASE}/${created.plan.id}`, { method: "DELETE" }),
			withId(created.plan.id),
		);
		assert.equal(response.status, 200);
		assert.equal(studyPlan.getStudyPlan(created.plan.id), null);
		assert.equal(count("study_plan_items"), 0);
		assert.equal(materials.getMaterial(created.plan.id), null);
		assert.equal(academic.listAssessments({ courseId }).length, 1, "the plan is a source, not an owner");
	});
});
