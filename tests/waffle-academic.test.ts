/**
 * Segment 13 · task 13.1 — terms, courses and class blocks.
 *
 * The store rules are exercised through the server functions only (never raw
 * SQL for seeding), exactly like the segment-09 store tests: a course belongs
 * to a term and its code is unique within that term; credits are positive; a
 * block's weekday is 1–7 and start < end inside one day; archiving a course
 * hides it from lists and the timetable but never destroys its tasks.
 *
 * Hermetic like every waffle test: LH_DATA_DIR before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-academic-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { WaffleNotFoundError, WaffleValidationError } = await import(
	"../src/server/waffle/entries.ts"
);
const academic = await import("../src/server/waffle/academic.ts");
const tasks = await import("../src/server/waffle/tasks.ts");

/** Sat 7 Nov 2026, 10:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-07T02:00:00.000Z");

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

function count(table: "terms" | "courses" | "class_blocks" | "tasks" | "activity"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

function seededTerm(name = "Semester 1") {
	return academic.createTerm({ name, startDate: "2026-09-01", endDate: "2026-12-20", kind: "semester", now: NOW });
}

function seededCourse(termId: string, code = "CS101", title = "Intro to CS") {
	return academic.createCourse({ termId, code, title, credits: 3, now: NOW });
}

describe("terms", () => {
	it("creates, reads, lists and updates a term", () => {
		const term = seededTerm();
		assert.equal(term.name, "Semester 1");
		assert.equal(term.startDate, "2026-09-01");
		assert.deepEqual(academic.listTerms(), [term]);
		assert.equal(academic.getTerm(term.id)?.kind, "semester");

		const renamed = academic.updateTerm(term.id, { name: "Semester One", endDate: "2026-12-24" });
		assert.equal(renamed.name, "Semester One");
		assert.equal(renamed.endDate, "2026-12-24");
		assert.equal(academic.getTerm("missing"), null);
	});

	it("refuses an empty name and a start after the end", () => {
		assert.throws(() => academic.createTerm({ name: "  " }), WaffleValidationError);
		assert.throws(
			() => academic.createTerm({ name: "Bad", startDate: "2026-12-01", endDate: "2026-09-01" }),
			WaffleValidationError,
		);
	});

	it("deletes only when empty, or cascades by detaching its courses", () => {
		const term = seededTerm();
		const course = seededCourse(term.id);

		assert.throws(() => academic.deleteTerm(term.id), WaffleValidationError);
		assert.equal(academic.getTerm(term.id)?.id, term.id, "a refused delete changes nothing");

		academic.deleteTerm(term.id, { cascade: true });
		assert.equal(academic.getTerm(term.id), null);
		const detached = academic.getCourse(course.id);
		assert.ok(detached, "a course is never silently destroyed with its term");
		assert.equal(detached.termId, null);
	});

	it("requires the term to exist when updating", () => {
		assert.throws(() => academic.updateTerm("missing", { name: "X" }), WaffleNotFoundError);
	});
});

describe("courses", () => {
	it("belongs to a term and is listed per term", () => {
		const first = seededTerm("Semester 1");
		const second = seededTerm("Semester 2");
		const cs = seededCourse(first.id, "CS101", "Intro to CS");
		const math = seededCourse(second.id, "MA101", "Calculus");

		assert.equal(cs.termId, first.id);
		assert.deepEqual(
			academic.listCourses({ termId: first.id }).map((course) => course.id),
			[cs.id],
		);
		assert.deepEqual(
			academic.listCourses({ termId: second.id }).map((course) => course.id),
			[math.id],
		);
		assert.equal(academic.listCourses().length, 2);
		assert.equal(academic.getCourse(cs.id)?.credits, 3);
	});

	it("requires an existing term and a positive credit value", () => {
		assert.throws(
			() => academic.createCourse({ termId: "missing", code: "CS1", title: "x" }),
			WaffleNotFoundError,
		);
		const term = seededTerm();
		assert.throws(
			() => academic.createCourse({ termId: term.id, code: "CS1", title: "x", credits: 0 }),
			WaffleValidationError,
		);
		assert.throws(
			() => academic.createCourse({ termId: term.id, code: "CS1", title: "x", credits: -1 }),
			WaffleValidationError,
		);
		assert.throws(
			() => academic.createCourse({ termId: term.id, code: "  ", title: "x" }),
			WaffleValidationError,
		);
	});

	it("keeps the code unique per term, case-insensitively", () => {
		const term = seededTerm();
		const other = seededTerm("Semester 2");
		seededCourse(term.id, "CS101");

		assert.throws(() => seededCourse(term.id, "cs101"), WaffleValidationError);
		const twin = seededCourse(other.id, "cs101");
		assert.equal(twin.code, "cs101", "another term may reuse the code");

		const second = seededCourse(term.id, "MA101", "Calculus");
		assert.throws(
			() => academic.updateCourse(second.id, { code: "cs101" }),
			WaffleValidationError,
			"reusing the code inside the same term is refused",
		);
		assert.throws(
			() => academic.updateCourse(twin.id, { termId: term.id }),
			WaffleValidationError,
			"moving a course into a term that already owns the code is refused",
		);
	});

	it("archives instead of deleting, hides from lists and the timetable, keeps its tasks", () => {
		const term = seededTerm();
		const course = seededCourse(term.id);
		const block = academic.createBlock({
			courseId: course.id,
			weekday: 1,
			startMin: 9 * 60,
			endMin: 10 * 60,
			room: "B-201",
			now: NOW,
		});
		const task = tasks.createTask({ title: "Read chapter 1", now: NOW });

		assert.equal(academic.courseBlocks(course.id).length, 1);
		academic.deleteCourse(course.id);

		assert.equal(academic.getCourse(course.id)?.archivedAt !== null, true);
		assert.deepEqual(academic.listCourses({ termId: term.id }), []);
		assert.equal(academic.listCourses({ termId: term.id, includeArchived: true }).length, 1);
		assert.deepEqual(academic.courseBlocks(course.id), [], "an archived course has no timetable");
		assert.deepEqual(academic.listBlocks({ courseId: course.id }), []);

		const live = tasks.getTask(task.id);
		assert.ok(live, "the task row survives archiving the course");
		assert.equal(live.archivedAt, null, "archive of a course never archives unrelated tasks");

		// The block row itself is kept: only the timetable view hides it.
		assert.equal(count("class_blocks"), 1);
		assert.equal(academic.getBlock(block.id)?.room, "B-201");
	});

	it("updates fields and validates the colour", () => {
		const term = seededTerm();
		const course = seededCourse(term.id);
		const updated = academic.updateCourse(course.id, {
			title: "Intro to Computer Science",
			instructor: "Dr Tan",
			color: "#f5b841",
		});
		assert.equal(updated.title, "Intro to Computer Science");
		assert.equal(updated.instructor, "Dr Tan");
		assert.equal(updated.color, "#f5b841");

		assert.throws(() => academic.updateCourse(course.id, { color: "gold" }), WaffleValidationError);
		assert.throws(() => academic.updateCourse("missing", { title: "x" }), WaffleNotFoundError);
	});
});

describe("class blocks", () => {
	it("validates the weekday and the minute range", () => {
		const term = seededTerm();
		const course = seededCourse(term.id);
		const base = { courseId: course.id, startMin: 540, endMin: 630 };

		for (const weekday of [0, 8, 1.5]) {
			assert.throws(() => academic.createBlock({ ...base, weekday }), WaffleValidationError);
		}
		assert.throws(
			() => academic.createBlock({ ...base, weekday: 1, startMin: 630 }),
			WaffleValidationError,
			"start must be before end",
		);
		assert.throws(
			() => academic.createBlock({ ...base, weekday: 1, startMin: -1 }),
			WaffleValidationError,
		);
		assert.throws(
			() => academic.createBlock({ ...base, weekday: 1, endMin: 1440 }),
			WaffleValidationError,
		);
		assert.throws(
			() => academic.createBlock({ ...base, weekday: 1, courseId: "missing" }),
			WaffleNotFoundError,
		);

		const valid = academic.createBlock({
			...base,
			weekday: 7,
			room: "Lab 2",
			kind: "lab",
			validFrom: "2026-09-01",
			validTo: "2026-12-20",
			now: NOW,
		});
		assert.equal(valid.weekday, 7);
		assert.equal(valid.startMin, 540);
		assert.equal(valid.endMin, 630);
		assert.equal(valid.startMin < valid.endMin, true);
	});

	it("lists a course's blocks in weekday then time order and filters archived courses", () => {
		const term = seededTerm();
		const course = seededCourse(term.id);
		const other = seededCourse(term.id, "MA101", "Calculus");
		const late = academic.createBlock({ courseId: course.id, weekday: 3, startMin: 660, endMin: 720, now: NOW });
		const early = academic.createBlock({ courseId: course.id, weekday: 1, startMin: 540, endMin: 600, now: NOW });
		const secondRoom = academic.createBlock({ courseId: course.id, weekday: 3, startMin: 480, endMin: 540, now: NOW });
		const otherBlock = academic.createBlock({ courseId: other.id, weekday: 2, startMin: 540, endMin: 600, now: NOW });

		assert.deepEqual(
			academic.courseBlocks(course.id).map((block) => block.id),
			[early.id, secondRoom.id, late.id],
		);
		assert.equal(academic.listBlocks().length, 4);
		assert.deepEqual(
			academic.listBlocks({ courseId: course.id }).map((block) => block.id),
			[early.id, secondRoom.id, late.id],
		);

		academic.deleteCourse(other.id);
		assert.deepEqual(
			academic.listBlocks().map((block) => block.id),
			[early.id, secondRoom.id, late.id],
			"the archived course's block disappears from the timetable",
		);
		assert.equal(academic.getBlock(otherBlock.id)?.id, otherBlock.id, "the row is kept");
	});

	it("updates both ends together and deletes", () => {
		const term = seededTerm();
		const course = seededCourse(term.id);
		const block = academic.createBlock({ courseId: course.id, weekday: 2, startMin: 540, endMin: 600, now: NOW });

		assert.throws(
			() => academic.updateBlock(block.id, { startMin: 610 }),
			WaffleValidationError,
			"start must stay before the unchanged end",
		);
		const moved = academic.updateBlock(block.id, { startMin: 600, endMin: 660, room: "A-1" });
		assert.equal(moved.startMin, 600);
		assert.equal(moved.endMin, 660);
		assert.equal(moved.room, "A-1");

		academic.deleteBlock(block.id);
		assert.equal(academic.getBlock(block.id), null);
		assert.throws(() => academic.deleteBlock(block.id), WaffleNotFoundError);
	});
});
