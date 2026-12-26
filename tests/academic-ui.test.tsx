/**
 * Segment 14 · task 14.1 — the courses list and the course page (design
 * §8.6, §12.1, §12.3).
 *
 * SSR pins only: the list's rows (code, title, credits, next deadline, the
 * 3 px course-colour rail), the term selector, the inline add-course form
 * (a `<details>`, never a modal stack), the five tabs and their quiet empty
 * lines. The table, the timetable and the grade card are segment 14.2's
 * files and tests; the course page's panels arrive there.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	AcademicSurface,
	CourseList,
	deadlineLabel,
	nextDeadline,
} from "../components/waffle/academic/course-list.tsx";
import { ACADEMIC_TABS, CoursePage } from "../components/waffle/academic/course-page.tsx";
import type { Assessment, Course, Term } from "../src/core/waffle/types.ts";

/** Sun 1 Nov 2026, 12:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T04:00:00.000Z");

const term = (over: Partial<Term> = {}): Term => ({
	id: "t-1",
	name: "Semester 2",
	startDate: "2026-10-01",
	endDate: "2027-02-01",
	kind: "semester",
	...over,
});

const course = (over: Partial<Course> = {}): Course => ({
	id: "c-1",
	termId: "t-1",
	code: "MATH 201",
	title: "Linear Algebra",
	instructor: "Dr. Lim",
	credits: 3,
	color: "#3e63dd",
	notes: null,
	archivedAt: null,
	createdAt: "2026-10-01T00:00:00.000Z",
	...over,
});

const assessment = (over: Partial<Assessment> = {}): Assessment => ({
	id: "a-1",
	courseId: "c-1",
	title: "Problem set 1",
	kind: "assignment",
	dueAt: "2026-11-06T10:00:00.000Z",
	deadlineAt: null,
	weightPct: 20,
	maxScore: 100,
	score: null,
	status: "open",
	taskId: "task-1",
	notes: null,
	createdAt: "2026-10-01T00:00:00.000Z",
	updatedAt: "2026-10-01T00:00:00.000Z",
	...over,
});

const TERMS = [term()];
const COURSES = [course(), course({ id: "c-2", code: "PHYS 110", title: "Mechanics", instructor: "Dr. Tan", credits: 4, color: "#e5484d" })];
const ASSESSMENTS = [
	assessment(),
	assessment({ id: "a-2", courseId: "c-2", title: "Lab report", dueAt: "2026-11-03T10:00:00.000Z" }),
	// `a-1` has the later due; `a-3` is a duplicate course deadline candidate.
	assessment({ id: "a-3", courseId: "c-1", title: "Quiz 1", dueAt: "2026-11-10T10:00:00.000Z" }),
];

function renderList(over: Partial<React.ComponentProps<typeof CourseList>> = {}): string {
	return renderToStaticMarkup(
		<CourseList
			terms={TERMS}
			courses={COURSES}
			assessments={ASSESSMENTS}
			selectedTermId="t-1"
			now={NOW}
			{...over}
		/>,
	);
}

describe("the courses list (design §8.6)", () => {
	it("shows code, title, credits, next deadline and the 3 px colour rail", () => {
		const html = renderList();
		assert.equal((html.match(/data-testid="course-row"/g) ?? []).length, 2);
		assert.ok(html.includes("MATH 201") && html.includes("Linear Algebra"));
		assert.ok(html.includes("PHYS 110") && html.includes("Mechanics"));
		assert.ok(html.includes("3 cr") && html.includes("4 cr"));
		// The 3 px rail carries the course colour — never a filled card.
		assert.ok(html.includes("border-l-[3px]"));
		assert.ok(html.includes("#3e63dd") && html.includes("#e5484d"));
		assert.ok(html.includes('data-testid="course-deadline"'));
		assert.ok(html.includes("Fri 6 Nov"), "the earliest not-yet-due assessment");
		assert.ok(html.includes("Tue 3 Nov"));
	});

	it("is a term selector plus rows; a term filters the list", () => {
		const filtered = renderList({ selectedTermId: "t-2", terms: [...TERMS, term({ id: "t-2", name: "Semester 1" })] });
		assert.ok(filtered.includes('data-testid="term-select"'));
		assert.ok(filtered.includes("Semester 2") && filtered.includes("Semester 1"));
		assert.ok(!filtered.includes("MATH 201"), "only the selected term's courses");
	});

	it("the add-course affordance is an inline form, not a modal", () => {
		const html = renderList();
		assert.ok(html.includes('data-testid="add-course"'));
		assert.ok(html.includes("<details"), "a native details, no dialog stack");
		assert.ok(html.includes('name="code"') && html.includes('name="title"'));
		assert.ok(html.includes('data-testid="add-course-submit"'));
		assert.ok(!html.includes("role=\"dialog\""), "no modal");
	});

	it("empty states are one quiet line each", () => {
		assert.ok(renderList({ terms: [], courses: [], selectedTermId: null }).includes("No terms yet."));
		assert.ok(renderList({ courses: [], selectedTermId: "t-1" }).includes("No courses yet."));
	});

	it("with no term the disabled add form says why", () => {
		const empty = renderList({ terms: [], courses: [], selectedTermId: null });
		assert.ok(empty.includes('data-testid="add-course-hint"'));
		assert.ok(empty.includes("Add a term first"));
		assert.ok(!renderList().includes('data-testid="add-course-hint"'), "no hint once a term exists");
	});

	it("nextDeadline picks the earliest future due date for one course", () => {
		assert.equal(nextDeadline("c-1", ASSESSMENTS, NOW)?.id, "a-1");
		assert.equal(nextDeadline("c-2", ASSESSMENTS, NOW)?.id, "a-2");
		// Past deadlines are not "next"; a course with none is honestly null.
		const past = [assessment({ id: "past", dueAt: "2026-10-01T10:00:00.000Z" })];
		assert.equal(nextDeadline("c-1", past, NOW), null);
		assert.equal(deadlineLabel(assessment(), NOW), "Fri 6 Nov");
	});
});

describe("the course page (design §12.3)", () => {
	it("renders the header, the course meta and the five tabs in order", () => {
		const html = renderToStaticMarkup(
			<CoursePage course={course()} term={term()} />,
		);
		assert.ok(html.includes("lh-drag") && html.includes("h-15"), "the shared TopBar");
		assert.ok(html.includes("MATH 201") && html.includes("Linear Algebra"), "serif header");
		assert.ok(html.includes("Dr. Lim") && html.includes("Semester 2"), "instructor + term");
		const positions = ACADEMIC_TABS.map((tab) => html.indexOf(`data-testid="tab-${tab.id}"`));
		assert.ok(positions.every((index) => index >= 0), "every tab renders");
		assert.deepEqual([...positions].sort((a, b) => a - b), positions, "tab order is the design's");
		assert.ok(html.includes(">Assignments<") && html.includes(">Readings<") && html.includes(">Schedule<") && html.includes(">Lectures<") && html.includes(">Grade<"));
	});

	it("each empty panel is one quiet line", () => {
		for (const [tab, line] of [
			["assignments", "No assessments yet."],
			["readings", "No readings yet."],
			["schedule", "No classes on the timetable yet."],
			["lectures", "No lectures yet."],
		] as const) {
			const html = renderToStaticMarkup(
				<CoursePage course={course()} term={term()} initialTab={tab} />,
			);
			assert.ok(html.includes(line), `${tab}: ${line}`);
			assert.ok(html.includes(`data-testid="panel-${tab}"`));
		}
	});

	it("a supplied panel renders only in its own tab", () => {
		const assignments = <p data-testid="fake-assignments">The table lands in 14.2.</p>;
		const open = renderToStaticMarkup(
			<CoursePage course={course()} term={term()} assignments={assignments} />,
		);
		assert.ok(open.includes('data-testid="fake-assignments"'));
		const other = renderToStaticMarkup(
			<CoursePage course={course()} term={term()} initialTab="readings" assignments={assignments} />,
		);
		assert.ok(!other.includes('data-testid="fake-assignments"'));
	});
});

describe("the connected academic surface", () => {
	it("is a client surface (the page shell mounts it, no server reads in the page)", () => {
		assert.equal(typeof AcademicSurface, "function");
	});
});
