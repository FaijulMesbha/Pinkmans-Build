/**
 * Segment 13 · task 13.3 — readings and lectures (design §8.6).
 *
 * A reading's status is the reading's own; an entry link is a REFERENCE,
 * never a copy — deleting the entry nulls the link and leaves the academic
 * row alive. A lecture is the bridge to the graph: it may point at a chat
 * session, an imported source and an entry, with the same nulling rule.
 *
 * Hermetic like every waffle test: LH_DATA_DIR before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-readings-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest } = await import("../src/server/waffle/db.ts");
const { WaffleNotFoundError, WaffleValidationError, createEntry, deleteEntry } = await import(
	"../src/server/waffle/entries.ts"
);
const academic = await import("../src/server/waffle/academic.ts");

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

function seededCourse(code = "CS101") {
	const term = academic.createTerm({ name: "Semester 1", now: NOW });
	return academic.createCourse({ termId: term.id, code, title: "Intro to CS", now: NOW });
}

function note(text: string) {
	return createEntry({ text, chip: "note", idempotencyKey: `note-${Math.random()}`, now: NOW }).entry;
}

describe("readings", () => {
	it("walks unread → reading → done and refuses an unknown status", () => {
		const course = seededCourse();
		const reading = academic.createReading({
			courseId: course.id,
			title: "Chapter 1",
			source: "CLRS",
			pages: "1–24",
			dueAt: "2026-11-09",
			now: NOW,
		});
		assert.equal(reading.status, "unread");
		assert.equal(reading.dueAt, "2026-11-08T16:00:00.000Z", "a local date becomes UTC midnight KL");

		assert.equal(academic.updateReading(reading.id, { status: "reading" }).status, "reading");
		assert.equal(academic.updateReading(reading.id, { status: "done" }).status, "done");
		assert.throws(
			() => academic.updateReading(reading.id, { status: "skimmed" }),
			WaffleValidationError,
		);
		assert.throws(
			() => academic.createReading({ courseId: course.id, title: "x", status: "later" }),
			WaffleValidationError,
		);
	});

	it("requires a live course and an existing entry when linking", () => {
		const course = seededCourse();
		assert.throws(
			() => academic.createReading({ courseId: "missing", title: "x" }),
			WaffleNotFoundError,
		);
		assert.throws(
			() => academic.createReading({ courseId: course.id, title: "x", entryId: "missing" }),
			WaffleNotFoundError,
		);

		const archived = seededCourse("CS102");
		academic.deleteCourse(archived.id);
		assert.throws(
			() => academic.createReading({ courseId: archived.id, title: "x" }),
			WaffleValidationError,
			"an archived course takes no new readings",
		);
	});

	it("links to an entry without copying its text", () => {
		const course = seededCourse();
		const entry = note("A note about chapter one");
		const reading = academic.createReading({
			courseId: course.id,
			title: "Chapter 1",
			entryId: entry.id,
			now: NOW,
		});
		assert.equal(reading.entryId, entry.id);
		assert.equal("body" in reading, false, "the reading carries a reference, not the note");

		academic.updateReading(reading.id, { status: "done" });
		const unchanged = academic.getReading(reading.id);
		assert.equal(unchanged?.entryId, entry.id);
		assert.equal(unchanged?.title, "Chapter 1", "the reading's title is its own");
	});

	it("nulls the reference when the entry is deleted, and keeps the reading", () => {
		const course = seededCourse();
		const softEntry = note("soft deleted note");
		const soft = academic.createReading({
			courseId: course.id,
			title: "Soft",
			entryId: softEntry.id,
			now: NOW,
		});
		deleteEntry(softEntry.id);
		assert.equal(academic.getReading(soft.id)?.entryId, null);
		assert.equal(academic.getReading(soft.id)?.status, "unread", "the reading is untouched");

		const hardEntry = note("hard deleted note");
		const hard = academic.createReading({
			courseId: course.id,
			title: "Hard",
			entryId: hardEntry.id,
			now: NOW,
		});
		deleteEntry(hardEntry.id, { hard: true });
		assert.equal(academic.getReading(hard.id)?.entryId, null);
		assert.ok(academic.getReading(hard.id), "the reading row survives the entry");
	});

	it("reads a course's workload ordered by due, undated last, and deletes", () => {
		const course = seededCourse();
		const other = seededCourse("MA101");
		const undated = academic.createReading({ courseId: course.id, title: "Later", now: NOW });
		const due = academic.createReading({
			courseId: course.id,
			title: "Sooner",
			dueAt: "2026-11-08T10:00:00.000Z",
			now: NOW,
		});
		academic.createReading({ courseId: other.id, title: "Elsewhere", now: NOW });

		assert.deepEqual(
			academic.courseReadings(course.id).map((row) => row.id),
			[due.id, undated.id],
		);
		assert.deepEqual(academic.courseReadings("missing"), []);

		academic.deleteReading(due.id);
		assert.equal(academic.getReading(due.id), null);
		assert.throws(() => academic.deleteReading(due.id), WaffleNotFoundError);
	});
});

describe("lectures", () => {
	it("stores the date, topic and the three references", () => {
		const course = seededCourse();
		const entry = note("Lecture note");
		const lecture = academic.createLecture({
			courseId: course.id,
			onDate: "2026-11-03",
			topic: "Recursion",
			sessionId: "chat-1",
			sourceId: "source-9",
			entryId: entry.id,
			now: NOW,
		});
		assert.equal(lecture.onDate, "2026-11-03");
		assert.equal(lecture.topic, "Recursion");
		assert.equal(lecture.sessionId, "chat-1");
		assert.equal(lecture.sourceId, "source-9");
		assert.equal(lecture.entryId, entry.id);

		assert.throws(
			() => academic.createLecture({ courseId: course.id, onDate: "03/11/2026" }),
			WaffleValidationError,
		);
		assert.throws(
			() => academic.createLecture({ courseId: "missing", onDate: "2026-11-03" }),
			WaffleNotFoundError,
		);
		assert.throws(
			() => academic.createLecture({ courseId: course.id, onDate: "2026-11-03", entryId: "missing" }),
			WaffleNotFoundError,
		);
	});

	it("nulls the entry reference when the entry is deleted, never the lecture", () => {
		const course = seededCourse();
		const entry = note("Lecture note");
		const lecture = academic.createLecture({
			courseId: course.id,
			onDate: "2026-11-03",
			topic: "Graphs",
			sessionId: "chat-7",
			entryId: entry.id,
			now: NOW,
		});
		deleteEntry(entry.id);

		const survived = academic.getLecture(lecture.id);
		assert.ok(survived);
		assert.equal(survived.entryId, null);
		assert.equal(survived.sessionId, "chat-7", "the other references are not touched");
		assert.equal(survived.topic, "Graphs");
	});

	it("lists a course's lectures in date order and deletes one", () => {
		const course = seededCourse();
		const second = academic.createLecture({ courseId: course.id, onDate: "2026-11-10", topic: "B", now: NOW });
		const first = academic.createLecture({ courseId: course.id, onDate: "2026-11-03", topic: "A", now: NOW });

		assert.deepEqual(
			academic.listLectures({ courseId: course.id }).map((row) => row.id),
			[first.id, second.id],
		);
		academic.deleteLecture(second.id);
		assert.equal(academic.getLecture(second.id), null);
		assert.throws(() => academic.deleteLecture(second.id), WaffleNotFoundError);
	});

	it("updates the date and topic", () => {
		const course = seededCourse();
		const lecture = academic.createLecture({ courseId: course.id, onDate: "2026-11-03", now: NOW });
		const moved = academic.updateLecture(lecture.id, { onDate: "2026-11-04", topic: "Sorting" });
		assert.equal(moved.onDate, "2026-11-04");
		assert.equal(moved.topic, "Sorting");
		assert.throws(() => academic.updateLecture(lecture.id, { onDate: "nope" }), WaffleValidationError);
	});
});
