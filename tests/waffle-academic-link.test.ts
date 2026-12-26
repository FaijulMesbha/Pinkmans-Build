/**
 * Segment 13 · task 13.2 — the assessment ↔ task linkage (design §8.6).
 *
 * The design's law: the task is the ONE row Today renders and the
 * assessment is the record behind it, so the two can never disagree. These
 * tests drive both sides — the academic store and the segment-09 task store
 * — and assert the task fields as well as the assessment fields, exactly as
 * the brief demands.
 *
 * Hermetic like every waffle test: LH_DATA_DIR before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-academic-link-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { WaffleNotFoundError, WaffleValidationError } = await import(
	"../src/server/waffle/entries.ts"
);
const { subscribe } = await import("../src/core/events.ts");
const academic = await import("../src/server/waffle/academic.ts");
const tasks = await import("../src/server/waffle/tasks.ts");

/** Sat 7 Nov 2026, 10:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-07T02:00:00.000Z");
/** 22:00 the same local day. */
const DUE = "2026-11-07T14:00:00.000Z";
const DEADLINE = "2026-11-10T14:00:00.000Z";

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

function count(table: "assessments" | "tasks" | "activity" | "reminders"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

function spacedCourse(code = "CS101") {
	const term = academic.createTerm({ name: "Semester 1", now: NOW });
	const course = academic.createCourse({
		termId: term.id,
		code,
		title: "Intro to Computer Science",
		credits: 3,
		now: NOW,
	});
	return { term, course };
}

function seededAssessment(
	courseId: string,
	overrides: Partial<Parameters<typeof academic.createAssessment>[0]> = {},
) {
	return academic.createAssessment({
		courseId,
		title: "Assignment 1",
		kind: "assignment",
		dueAt: DUE,
		deadlineAt: DEADLINE,
		weightPct: 20,
		maxScore: 100,
		now: NOW,
		...overrides,
	});
}

function listen(): { events: ServerEvent[]; off: () => void } {
	const events: ServerEvent[] = [];
	const off = subscribe((event) => events.push(event));
	return { events, off };
}

describe("assessment → task", () => {
	it("creating one with a due date creates exactly one linked task", () => {
		const { course } = spacedCourse();
		const watcher = listen();
		const assessment = seededAssessment(course.id);
		watcher.off();

		assert.ok(assessment.taskId !== null, "the assessment stores its task id");
		const task = tasks.getTask(assessment.taskId);
		assert.ok(task !== null);
		assert.equal(task.title, "CS101 — Assignment 1");
		assert.equal(task.dueAt, DUE);
		assert.equal(task.dueHasTime, true);
		assert.equal(task.deadlineAt, DEADLINE);
		assert.equal(task.entryId, null);
		assert.equal(task.completedAt, null);
		assert.equal(task.projectId, null);
		assert.equal(count("tasks"), 1, "one assessment owns one task, not two");

		assert.equal(task.reminders.length, 1, "the automatic reminder applies once, on task creation");

		const today = tasks.listTasks({ view: "today", now: NOW });
		assert.deepEqual(
			today.tasks.map((row) => row.id),
			[task.id],
			"Today renders the task once and never the assessment",
		);
		assert.equal(watcher.events.length, 1, "one mutation, one waffle-changed");
	});

	it("does not create a task without a date, and creates it once when the date arrives", () => {
		const { course } = spacedCourse();
		const assessment = academic.createAssessment({
			courseId: course.id,
			title: "Quiz 1",
			kind: "quiz",
			now: NOW,
		});
		assert.equal(assessment.taskId, null);
		assert.equal(count("tasks"), 0);

		const dated = academic.updateAssessment(assessment.id, { dueAt: DUE });
		assert.ok(dated.taskId !== null);
		assert.equal(count("tasks"), 1);

		const taskId = dated.taskId;
		const again = academic.updateAssessment(assessment.id, { dueAt: DUE, title: "Quiz One" });
		assert.equal(again.taskId, taskId, "a second date write reuses the same task");
		assert.equal(count("tasks"), 1);
		assert.equal(tasks.getTask(taskId)?.title, "CS101 — Quiz One");
	});

	it("editing the assessment date updates the task in the same write", () => {
		const { course } = spacedCourse();
		const assessment = seededAssessment(course.id);
		const taskId = assessment.taskId ?? "";
		const next = "2026-11-09T14:00:00.000Z";

		const updated = academic.updateAssessment(assessment.id, { dueAt: next });
		assert.equal(updated.dueAt, next);
		assert.equal(tasks.getTask(taskId)?.dueAt, next);
	});

	it("editing the task date updates the assessment", () => {
		const { course } = spacedCourse();
		const assessment = seededAssessment(course.id);
		const taskId = assessment.taskId ?? "";
		const next = "2026-11-12T06:00:00.000Z";

		tasks.updateTask(taskId, { dueAt: next }, { now: NOW });

		const linked = academic.getAssessment(assessment.id);
		assert.ok(linked);
		assert.equal(linked.dueAt, next);
		const row = waffleDb().prepare("SELECT due_at FROM assessments WHERE id = ?").get(assessment.id) as {
			due_at: string;
		};
		assert.equal(row.due_at, next, "the stored row agrees, not just the read");
	});

	it("keeps the deadline in step in both directions", () => {
		const { course } = spacedCourse();
		const assessment = seededAssessment(course.id);
		const taskId = assessment.taskId ?? "";
		const nextDeadline = "2026-11-15T14:00:00.000Z";

		academic.updateAssessment(assessment.id, { deadlineAt: nextDeadline });
		assert.equal(tasks.getTask(taskId)?.deadlineAt, nextDeadline);

		const taskDeadline = "2026-11-16T14:00:00.000Z";
		tasks.updateTask(taskId, { deadlineAt: taskDeadline }, { now: NOW });
		assert.equal(academic.getAssessment(assessment.id)?.deadlineAt, taskDeadline);
	});

	it("keeps the <CODE> — <title> task title current on both edits", () => {
		const { course } = spacedCourse();
		const assessment = seededAssessment(course.id);
		const taskId = assessment.taskId ?? "";

		academic.updateAssessment(assessment.id, { title: "Problem Set 1" });
		assert.equal(tasks.getTask(taskId)?.title, "CS101 — Problem Set 1");

		academic.updateCourse(course.id, { code: "CS102" });
		assert.equal(tasks.getTask(taskId)?.title, "CS102 — Problem Set 1");
	});
});

describe("completion and deletion", () => {
	it("completing the task marks the assessment submitted and un-completing returns it to open", () => {
		const { course } = spacedCourse();
		const assessment = seededAssessment(course.id);
		const taskId = assessment.taskId ?? "";

		tasks.completeTask(taskId, { now: NOW });
		assert.equal(academic.getAssessment(assessment.id)?.status, "submitted");
		const stored = waffleDb().prepare("SELECT status FROM assessments WHERE id = ?").get(assessment.id) as {
			status: string;
		};
		assert.equal(stored.status, "submitted");

		tasks.uncompleteTask(taskId, { now: NOW });
		assert.equal(academic.getAssessment(assessment.id)?.status, "open");
	});

	it("deleting the task clears the link and leaves the assessment open", () => {
		const { course } = spacedCourse();
		const soft = seededAssessment(course.id);
		tasks.completeTask(soft.taskId ?? "", { now: NOW });
		tasks.deleteTask(soft.taskId ?? "", { now: NOW });

		const reading = academic.getAssessment(soft.id);
		assert.ok(reading);
		assert.equal(reading.taskId, null, "the task row is archived, the reference is gone");
		assert.equal(reading.status, "open", "the academic record is never destroyed");

		const hard = seededAssessment(course.id, { title: "Assignment 2" });
		tasks.deleteTask(hard.taskId ?? "", { hard: true, now: NOW });
		const hardRead = academic.getAssessment(hard.id);
		assert.equal(hardRead?.taskId, null);
		assert.equal(hardRead?.status, "open");
	});

	it("deleting the assessment is explicit: 400 without cascade, both rows with it", () => {
		const { course } = spacedCourse();
		const assessment = seededAssessment(course.id);
		const taskId = assessment.taskId ?? "";

		assert.throws(() => academic.deleteAssessment(assessment.id), WaffleValidationError);
		assert.equal(count("assessments"), 1, "a refused delete changes nothing");
		assert.ok(tasks.getTask(taskId));

		academic.deleteAssessment(assessment.id, { cascade: true });
		assert.equal(academic.getAssessment(assessment.id), null);
		assert.equal(tasks.getTask(taskId), null);
		assert.equal(count("assessments"), 0);
		assert.equal(count("tasks"), 0);
	});

	it("deletes a due-less assessment without a cascade", () => {
		const { course } = spacedCourse();
		const assessment = academic.createAssessment({
			courseId: course.id,
			title: "Reading response",
			kind: "assignment",
			now: NOW,
		});
		academic.deleteAssessment(assessment.id);
		assert.equal(academic.getAssessment(assessment.id), null);
	});

	it("archiving a course archives its tasks but keeps the assessments", () => {
		const { course } = spacedCourse();
		const first = seededAssessment(course.id);
		const second = seededAssessment(course.id, { title: "Exam", kind: "exam", dueAt: "2026-11-20T06:00:00.000Z" });

		assert.throws(() => academic.deleteCourse(course.id), WaffleValidationError);
		assert.equal(tasks.getTask(first.taskId ?? "")?.archivedAt, null, "a refused delete changes nothing");

		academic.deleteCourse(course.id, { cascade: true });
		for (const assessment of [first, second]) {
			const task = tasks.getTask(assessment.taskId ?? "");
			assert.ok(task, "archive keeps the task row");
			assert.notEqual(task.archivedAt, null, "the linked task is archived, never deleted");
			assert.ok(academic.getAssessment(assessment.id), "the assessment row survives");
		}
		assert.deepEqual(tasks.listTasks({ now: NOW }).tasks, [], "archived tasks leave the lists");
	});

	it("404s an unknown assessment", () => {
		assert.equal(academic.getAssessment("missing"), null);
		assert.throws(() => academic.deleteAssessment("missing"), WaffleNotFoundError);
	});
});

describe("course grade", () => {
	it("returns the computed shape plus the per-assessment rows", () => {
		const { course } = spacedCourse();
		seededAssessment(course.id, { title: "Assignment 1", weightPct: 20, maxScore: 100, score: 80 });
		seededAssessment(course.id, { title: "Assignment 2", weightPct: 30, maxScore: 50, score: 45 });
		seededAssessment(course.id, { title: "Final", kind: "exam", weightPct: 50, dueAt: null });

		const result = academic.courseGrade(course.id);
		assert.equal(result.courseId, course.id);
		assert.equal(result.assessments.length, 3);
		assert.equal(result.grade.earnedPct, 86);
		assert.equal(result.grade.gradedWeightPct, 50);
		assert.equal(result.grade.remainingWeightPct, 50);
		assert.equal(result.grade.projectedPct, 86);
		assert.equal(result.grade.letter, "B");
	});

	it("404s an unknown course", () => {
		assert.throws(() => academic.courseGrade("missing"), WaffleNotFoundError);
	});
});

describe("segment acceptance", () => {
	it("a term, two courses and three weighted assessments: completion, table and grade agree", () => {
		const term = academic.createTerm({ name: "Semester 1", now: NOW });
		const cs = academic.createCourse({ termId: term.id, code: "CS101", title: "Intro to CS", now: NOW });
		const ma = academic.createCourse({ termId: term.id, code: "MA101", title: "Calculus", now: NOW });

		const assignment = seededAssessment(cs.id, {
			title: "Assignment 1",
			weightPct: 20,
			maxScore: 100,
			score: 80,
		});
		const quiz = seededAssessment(cs.id, {
			title: "Quiz 1",
			kind: "quiz",
			dueAt: "2026-11-07T11:00:00.000Z",
			weightPct: 30,
			maxScore: 50,
			score: 45,
		});
		const final = seededAssessment(cs.id, {
			title: "Final",
			kind: "exam",
			dueAt: "2026-11-07T12:00:00.000Z",
			weightPct: 50,
			maxScore: 100,
			score: null,
		});

		// The hand-computed weighted average: (20·80 + 30·90) / 50 = 86.
		const grade = academic.courseGrade(cs.id).grade;
		assert.equal(grade.earnedPct, 86);
		assert.equal(grade.gradedWeightPct, 50);
		assert.equal(grade.remainingWeightPct, 50);
		assert.ok(Math.abs((grade.projectedPct ?? 0) - 86) < 0.01);

		// Completing one task flips exactly its assessment and nothing else.
		tasks.completeTask(final.taskId ?? "", { now: NOW });
		assert.equal(academic.getAssessment(final.id)?.status, "submitted");
		assert.equal(academic.getAssessment(assignment.id)?.status, "open");
		assert.equal(academic.getAssessment(quiz.id)?.status, "open");

		// The table agrees with the arithmetic: the rows the card grades are
		// the rows the table lists, in due order.
		const rows = academic.listAssessments({ courseId: cs.id });
		assert.deepEqual(
			rows.map((row) => row.id),
			[quiz.id, final.id, assignment.id],
		);
		const gradedRows = rows.filter((row) => row.score !== null);
		assert.equal(gradedRows.length, 2);
		assert.equal(academic.courseGrade(cs.id).grade.earnedPct, 86);

		// Today renders the open tasks once each; the assessments add no rows,
		// and the just-completed final is already gone from the list.
		const today = tasks.listTasks({ view: "today", now: NOW });
		assert.deepEqual(
			today.tasks.map((row) => row.id).sort(),
			[assignment.taskId, quiz.taskId].sort(),
		);
		assert.equal(today.tasks.length, 2);

		// A course with no weighted assessments returns nulls, not zeros.
		const empty = academic.courseGrade(ma.id).grade;
		assert.equal(empty.earnedPct, null);
		assert.equal(empty.letter, null);
	});
});
