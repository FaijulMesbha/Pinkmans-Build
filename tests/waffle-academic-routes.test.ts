/**
 * Segment 13 · task 13.4 — the academic routes.
 *
 * The handlers are driven directly (Request in, Response out) exactly as the
 * segment-05/09 route tests do; the data dir is a temp directory set before
 * the first import.
 *
 * Pinned here: every collection has GET/POST, every row has GET/PATCH/DELETE,
 * every POST requires `Idempotency-Key` (400 without) and replays the first
 * result, a key reused with a different payload is a 409, validation is a 400
 * with a message, an unknown id is a 404, cascade delete is explicit, the
 * grade route returns the computed shape plus its rows, and exactly one
 * `waffle-changed` fires per successful mutation (never for a replay or a
 * refusal).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-academic-routes-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { subscribe } = await import("../src/core/events.ts");

const termsRoute = await import("../app/api/waffle/academic/terms/route.ts");
const termRoute = await import("../app/api/waffle/academic/terms/[id]/route.ts");
const coursesRoute = await import("../app/api/waffle/academic/courses/route.ts");
const courseRoute = await import("../app/api/waffle/academic/courses/[id]/route.ts");
const blocksRoute = await import("../app/api/waffle/academic/blocks/route.ts");
const blockRoute = await import("../app/api/waffle/academic/blocks/[id]/route.ts");
const assessmentsRoute = await import("../app/api/waffle/academic/assessments/route.ts");
const assessmentRoute = await import("../app/api/waffle/academic/assessments/[id]/route.ts");
const readingsRoute = await import("../app/api/waffle/academic/readings/route.ts");
const readingRoute = await import("../app/api/waffle/academic/readings/[id]/route.ts");
const lecturesRoute = await import("../app/api/waffle/academic/lectures/route.ts");
const lectureRoute = await import("../app/api/waffle/academic/lectures/[id]/route.ts");
const gradeRoute = await import("../app/api/waffle/academic/grade/[courseId]/route.ts");

const BASE = "http://localhost/api/waffle/academic";
const DUE = "2026-11-07T14:00:00.000Z";

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
	fs.rmSync(SETTINGS_FILE, { force: true });
}

beforeEach(freshDb);

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function request(
	method: string,
	url: string,
	options: { body?: unknown; headers?: Record<string, string> } = {},
): Request {
	const headers: Record<string, string> = { ...options.headers };
	if (options.body !== undefined) headers["content-type"] = "application/json";
	return new Request(url, {
		method,
		headers,
		...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
	});
}

function withId(id: string): { params: Promise<{ id: string }> } {
	return { params: Promise.resolve({ id }) };
}

type CollectionHandler = (req: Request) => Promise<Response>;
type RowHandler = (
	req: Request,
	context: { params: Promise<{ id: string }> },
) => Promise<Response>;

let keyCounter = 0;

function post(handler: CollectionHandler, url: string, body: unknown = {}, key = `auto-${keyCounter++}`) {
	return handler(
		request("POST", url, {
			body,
			headers: { "idempotency-key": key, "x-lh-device-id": "device-academic" },
		}),
	);
}

function listen(): { events: ServerEvent[]; off: () => void } {
	const events: ServerEvent[] = [];
	const off = subscribe((event) => events.push(event));
	return { events, off };
}

function count(table: "terms" | "courses" | "class_blocks" | "assessments" | "readings" | "lectures" | "tasks" | "activity"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

async function seedTerm(): Promise<{ id: string }> {
	const response = await post(termsRoute.POST, `${BASE}/terms`, { name: "Semester 1", kind: "semester" });
	assert.equal(response.status, 200);
	return (await response.json()) as { id: string };
}

async function seedCourse(termId: string, code = "CS101"): Promise<{ id: string }> {
	const response = await post(coursesRoute.POST, `${BASE}/courses`, {
		termId,
		code,
		title: "Intro to CS",
		credits: 3,
	});
	assert.equal(response.status, 200);
	return (await response.json()) as { id: string };
}

describe("POST plumbing", () => {
	it("requires Idempotency-Key on every collection POST", async () => {
		const cases: [CollectionHandler, string][] = [
			[termsRoute.POST, `${BASE}/terms`],
			[coursesRoute.POST, `${BASE}/courses`],
			[blocksRoute.POST, `${BASE}/blocks`],
			[assessmentsRoute.POST, `${BASE}/assessments`],
			[readingsRoute.POST, `${BASE}/readings`],
			[lecturesRoute.POST, `${BASE}/lectures`],
		];
		for (const [handler, url] of cases) {
			const response = await handler(request("POST", url, { body: {} }));
			assert.equal(response.status, 400, url);
			const body = (await response.json()) as { error: string };
			assert.match(body.error, /Idempotency-Key/, url);
		}
	});
});

describe("terms, courses and blocks over HTTP", () => {
	it("creates, lists, patches and deletes a term idempotently", async () => {
		const watcher = listen();
		const first = await post(termsRoute.POST, `${BASE}/terms`, { name: "Semester 1" }, "term-1");
		assert.equal(first.status, 200);
		const term = (await first.json()) as { id: string };

		const replay = await post(termsRoute.POST, `${BASE}/terms`, { name: "Semester 1" }, "term-1");
		assert.equal(replay.status, 200);
		assert.equal(((await replay.json()) as { id: string }).id, term.id);
		assert.equal(count("terms"), 1, "a replay writes nothing twice");

		const conflict = await post(termsRoute.POST, `${BASE}/terms`, { name: "Other term" }, "term-1");
		assert.equal(conflict.status, 409);

		const listed = (await (await termsRoute.GET(request("GET", `${BASE}/terms`))).json()) as {
			id: string;
		}[];
		assert.deepEqual(
			listed.map((row) => row.id),
			[term.id],
		);

		const patched = await termRoute.PATCH(
			request("PATCH", `${BASE}/terms/${term.id}`, { body: { name: "Semester One" } }),
			withId(term.id),
		);
		assert.equal(patched.status, 200);
		assert.equal(((await patched.json()) as { name: string }).name, "Semester One");

		const deleted = await termRoute.DELETE(request("DELETE", `${BASE}/terms/${term.id}`), withId(term.id));
		assert.equal(deleted.status, 200);
		const missing = await termRoute.GET(request("GET", `${BASE}/terms/${term.id}`), withId(term.id));
		assert.equal(missing.status, 404);
		watcher.off();
		assert.equal(watcher.events.length, 3, "create + patch + delete, no event for the replay/conflict");
	});

	it("creates a course, its block, and edits both", async () => {
		const term = await seedTerm();
		const courseResponse = await post(coursesRoute.POST, `${BASE}/courses`, {
			termId: term.id,
			code: "CS101",
			title: "Intro to CS",
			credits: 3,
			instructor: "Dr Tan",
		});
		assert.equal(courseResponse.status, 200);
		const course = (await courseResponse.json()) as { id: string; code: string };

		const duplicate = await post(coursesRoute.POST, `${BASE}/courses`, {
			termId: term.id,
			code: "cs101",
			title: "Twin",
		});
		assert.equal(duplicate.status, 400);

		const listed = (await (
			await coursesRoute.GET(request("GET", `${BASE}/courses?termId=${term.id}`))
		).json()) as { id: string }[];
		assert.deepEqual(
			listed.map((row) => row.id),
			[course.id],
		);

		const patchedCourse = await courseRoute.PATCH(
			request("PATCH", `${BASE}/courses/${course.id}`, { body: { credits: 4 } }),
			withId(course.id),
		);
		assert.equal(patchedCourse.status, 200);
		assert.equal(((await patchedCourse.json()) as { credits: number }).credits, 4);

		const badColor = await courseRoute.PATCH(
			request("PATCH", `${BASE}/courses/${course.id}`, { body: { color: "gold" } }),
			withId(course.id),
		);
		assert.equal(badColor.status, 400);

		const blockResponse = await post(blocksRoute.POST, `${BASE}/blocks`, {
			courseId: course.id,
			weekday: 1,
			startMin: 540,
			endMin: 630,
			room: "B-201",
		});
		assert.equal(blockResponse.status, 200);
		const block = (await blockResponse.json()) as { id: string };

		const badBlock = await post(blocksRoute.POST, `${BASE}/blocks`, {
			courseId: course.id,
			weekday: 8,
			startMin: 540,
			endMin: 630,
		});
		assert.equal(badBlock.status, 400);

		const blocks = (await (
			await blocksRoute.GET(request("GET", `${BASE}/blocks?courseId=${course.id}`))
		).json()) as { id: string; room: string }[];
		assert.deepEqual(
			blocks.map((row) => row.id),
			[block.id],
		);

		const moved = await blockRoute.PATCH(
			request("PATCH", `${BASE}/blocks/${block.id}`, { body: { startMin: 600, endMin: 660 } }),
			withId(block.id),
		);
		assert.equal(moved.status, 200);
		assert.equal(((await moved.json()) as { startMin: number }).startMin, 600);

		const removedBlock = await blockRoute.DELETE(
			request("DELETE", `${BASE}/blocks/${block.id}`),
			withId(block.id),
		);
		assert.equal(removedBlock.status, 200);
		assert.equal(count("class_blocks"), 0);

		const archived = await courseRoute.DELETE(
			request("DELETE", `${BASE}/courses/${course.id}`),
			withId(course.id),
		);
		assert.equal(archived.status, 200);
		const afterArchive = (await (
			await coursesRoute.GET(request("GET", `${BASE}/courses?termId=${term.id}`))
		).json()) as unknown[];
		assert.deepEqual(afterArchive, [], "an archived course is hidden from the list");
	});
});

describe("assessments and grade over HTTP", () => {
	it("creates the linked task, grades, and deletes only with cascade", async () => {
		const term = await seedTerm();
		const course = await seedCourse(term.id);
		const watcher = listen();

		const first = await post(assessmentsRoute.POST, `${BASE}/assessments`, {
			courseId: course.id,
			title: "Assignment 1",
			kind: "assignment",
			dueAt: DUE,
			weightPct: 20,
			maxScore: 100,
			score: 80,
		}, "assessment-1");
		assert.equal(first.status, 200);
		const assessment = (await first.json()) as { id: string; taskId: string | null };
		assert.ok(assessment.taskId, "the route created the linked task");
		assert.equal(count("tasks"), 1);

		const replay = await post(assessmentsRoute.POST, `${BASE}/assessments`, {
			courseId: course.id,
			title: "Assignment 1",
			kind: "assignment",
			dueAt: DUE,
			weightPct: 20,
			maxScore: 100,
			score: 80,
		}, "assessment-1");
		assert.equal(((await replay.json()) as { id: string }).id, assessment.id);
		assert.equal(count("tasks"), 1, "a replay never creates a second task");

		const listed = (await (
			await assessmentsRoute.GET(request("GET", `${BASE}/assessments?courseId=${course.id}`))
		).json()) as { id: string }[];
		assert.deepEqual(
			listed.map((row) => row.id),
			[assessment.id],
		);

		const graded = (await (
			await gradeRoute.GET(request("GET", `${BASE}/grade/${course.id}`), {
				params: Promise.resolve({ courseId: course.id }),
			})
		).json()) as {
			courseId: string;
			grade: { earnedPct: number | null; gradedWeightPct: number; letter: string | null };
			assessments: { id: string }[];
		};
		assert.equal(graded.courseId, course.id);
		assert.equal(graded.grade.earnedPct, 80);
		assert.equal(graded.grade.gradedWeightPct, 20);
		assert.equal(graded.grade.letter, "B");
		assert.deepEqual(
			graded.assessments.map((row) => row.id),
			[assessment.id],
		);

		const patched = await assessmentRoute.PATCH(
			request("PATCH", `${BASE}/assessments/${assessment.id}`, { body: { score: 90, title: "Assignment One" } }),
			withId(assessment.id),
		);
		assert.equal(patched.status, 200);
		const regraded = (await (
			await gradeRoute.GET(request("GET", `${BASE}/grade/${course.id}`), {
				params: Promise.resolve({ courseId: course.id }),
			})
		).json()) as { grade: { earnedPct: number | null } };
		assert.equal(regraded.grade.earnedPct, 90);

		const refused = await assessmentRoute.DELETE(
			request("DELETE", `${BASE}/assessments/${assessment.id}`),
			withId(assessment.id),
		);
		assert.equal(refused.status, 400);
		assert.match(((await refused.json()) as { error: string }).error, /cascade/);

		const deleted = await assessmentRoute.DELETE(
			request("DELETE", `${BASE}/assessments/${assessment.id}?cascade=1`),
			withId(assessment.id),
		);
		assert.equal(deleted.status, 200);
		assert.equal(count("assessments"), 0);
		assert.equal(count("tasks"), 0);

		const badWeight = await post(assessmentsRoute.POST, `${BASE}/assessments`, {
			courseId: course.id,
			title: "Bad",
			kind: "exam",
			weightPct: 150,
		});
		assert.equal(badWeight.status, 400);

		const unknown = await assessmentRoute.GET(
			request("GET", `${BASE}/assessments/missing`),
			withId("missing"),
		);
		assert.equal(unknown.status, 404);
		watcher.off();
		// create + patch + cascade delete; replay/conflict/refusal/badWeight add none.
		assert.equal(watcher.events.length, 3);
	});
});

describe("readings and lectures over HTTP", () => {
	it("CRUD for both, with the status patch and the 404s", async () => {
		const term = await seedTerm();
		const course = await seedCourse(term.id);

		const readingResponse = await post(readingsRoute.POST, `${BASE}/readings`, {
			courseId: course.id,
			title: "Chapter 1",
			source: "CLRS",
			pages: "1–24",
			dueAt: "2026-11-09",
		});
		assert.equal(readingResponse.status, 200);
		const reading = (await readingResponse.json()) as { id: string; status: string };
		assert.equal(reading.status, "unread");

		const patchedReading = await readingRoute.PATCH(
			request("PATCH", `${BASE}/readings/${reading.id}`, { body: { status: "done" } }),
			withId(reading.id),
		);
		assert.equal(patchedReading.status, 200);
		assert.equal(((await patchedReading.json()) as { status: string }).status, "done");

		const badStatus = await readingRoute.PATCH(
			request("PATCH", `${BASE}/readings/${reading.id}`, { body: { status: "skimmed" } }),
			withId(reading.id),
		);
		assert.equal(badStatus.status, 400);

		const readings = (await (
			await readingsRoute.GET(request("GET", `${BASE}/readings?courseId=${course.id}`))
		).json()) as { id: string }[];
		assert.deepEqual(
			readings.map((row) => row.id),
			[reading.id],
		);

		const lectureResponse = await post(lecturesRoute.POST, `${BASE}/lectures`, {
			courseId: course.id,
			onDate: "2026-11-03",
			topic: "Recursion",
			sessionId: "chat-1",
			sourceId: "source-9",
		});
		assert.equal(lectureResponse.status, 200);
		const lecture = (await lectureResponse.json()) as { id: string };

		const badDate = await post(lecturesRoute.POST, `${BASE}/lectures`, {
			courseId: course.id,
			onDate: "03/11/2026",
		});
		assert.equal(badDate.status, 400);

		const patchedLecture = await lectureRoute.PATCH(
			request("PATCH", `${BASE}/lectures/${lecture.id}`, { body: { topic: "Recursion and trees" } }),
			withId(lecture.id),
		);
		assert.equal(patchedLecture.status, 200);

		const lectures = (await (
			await lecturesRoute.GET(request("GET", `${BASE}/lectures?courseId=${course.id}`))
		).json()) as { id: string; topic: string }[];
		assert.deepEqual(
			lectures.map((row) => row.id),
			[lecture.id],
		);
		assert.equal(lectures[0]?.topic, "Recursion and trees");

		const deleteReading = await readingRoute.DELETE(
			request("DELETE", `${BASE}/readings/${reading.id}`),
			withId(reading.id),
		);
		assert.equal(deleteReading.status, 200);
		const deleteLecture = await lectureRoute.DELETE(
			request("DELETE", `${BASE}/lectures/${lecture.id}`),
			withId(lecture.id),
		);
		assert.equal(deleteLecture.status, 200);

		const goneReading = await readingRoute.GET(
			request("GET", `${BASE}/readings/${reading.id}`),
			withId(reading.id),
		);
		assert.equal(goneReading.status, 404);
		const goneLecture = await lectureRoute.GET(
			request("GET", `${BASE}/lectures/${lecture.id}`),
			withId(lecture.id),
		);
		assert.equal(goneLecture.status, 404);

		const unknownCourseGrade = await gradeRoute.GET(
			request("GET", `${BASE}/grade/missing`),
			{ params: Promise.resolve({ courseId: "missing" }) },
		);
		assert.equal(unknownCourseGrade.status, 404);
	});
});
