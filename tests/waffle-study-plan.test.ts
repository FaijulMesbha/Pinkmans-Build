/**
 * Segment 25 · task 25.1 — pure study-plan extraction.
 *
 * A ~20-line table across English, Malay and Arabic: assessment words and
 * their kind, `DD/MM`, `D Month YYYY`, month names in both languages,
 * `Week N` against the reference date, percentages, `weight: N`, `(N marks)`,
 * a line with two dates, a percentage in a separate table column, and a
 * week-only line. Plus the negative pins: a year and a page number are never
 * a weight, a line with nothing readable invents no date, the same input is
 * deterministic, and Bangla/Chinese text does not crash.
 *
 * Pure: no DB, no temp dir, no clock.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractPlan, type PlanItem } from "../src/core/waffle/study-plan.ts";

const ZONE = "Asia/Kuala_Lumpur";
/** Monday 3 August 2026, 08:00 in Kuala Lumpur. */
const NOW = new Date("2026-08-03T00:00:00.000Z");

const SYLLABUS = `Week 1 — Course introduction
Assignment 1 — 20 November 2026 — 20%
Quiz 2 | 20/11 | 15%
Tugasan 3: 5 Disember 2026, weight: 25
Peperiksaan akhir — 10 Januari 2027 (40 marks)
Baca halaman 45–60
Read Chapter 4 — pp. 45–60 — due 20/11
واجب 1 — ٢٠/١١ — 10%
امتحان نصف الفصل — 15/12
Project proposal | Week 5 | 10%
Final Project — 5 January 2027 — 30%
Final Exam — 12 January 2027 — 40%
Midterm test — 3/12 — (20 marks)
Assignment 4 released 1/11, due 20/11
Week 3 — 10%
Week 2: Tutorial 1
Assignment 5 — 2026 — 2026 pages
- Read pages 12-20 by 30/11
Kuiz 1 — 4 Februari 2027 — 5%`;

const SEGMENT = { anchor: "p1", label: "page 1 · syllabus", text: SYLLABUS };

function items(text = SYLLABUS): PlanItem[] {
	return extractPlan([{ ...SEGMENT, text }], { now: NOW, timeZone: ZONE });
}

function byTitle(all: readonly PlanItem[], title: string): PlanItem {
	const found = all.find((item) => item.title === title);
	assert.ok(found, `no item titled ${JSON.stringify(title)} in ${JSON.stringify(all.map((item) => item.title))}`);
	return found;
}

describe("extractPlan — the syllabus table", () => {
	it("reads every line that names a plan row, in reading order", () => {
		const all = items();
		assert.deepEqual(
			all.map((item) => item.title),
			[
				"Course introduction",
				"Assignment 1",
				"Quiz 2",
				"Tugasan 3",
				"Peperiksaan akhir",
				"Baca halaman 45–60",
				"Read Chapter 4 — pp. 45–60",
				"واجب 1",
				"امتحان نصف الفصل",
				"Project proposal",
				"Final Project",
				"Final Exam",
				"Midterm test",
				"Assignment 4 released",
				"Week 3",
				"Tutorial 1",
				"Assignment 5 — 2026 — 2026 pages",
				"Read pages 12-20",
				"Kuiz 1",
			],
		);
	});

	it("maps English, Malay and Arabic assessment words to their kind", () => {
		const cases: [string, PlanItem["kind"], PlanItem["assessmentKind"]][] = [
			["Assignment 1", "assessment", "assignment"],
			["Quiz 2", "assessment", "quiz"],
			["Tugasan 3", "assessment", "assignment"],
			["Peperiksaan akhir", "assessment", "exam"],
			["واجب 1", "assessment", "assignment"],
			["امتحان نصف الفصل", "assessment", "exam"],
			["Project proposal", "assessment", "project"],
			["Final Project", "assessment", "project"],
			["Final Exam", "assessment", "exam"],
			["Midterm test", "assessment", "exam"],
			["Kuiz 1", "assessment", "quiz"],
			["Baca halaman 45–60", "reading", null],
			["Read pages 12-20", "reading", null],
			["Week 3", "task", null],
		];
		for (const [title, kind, assessmentKind] of cases) {
			const item = byTitle(items(), title);
			assert.equal(item.kind, kind, title);
			assert.equal(item.assessmentKind, assessmentKind, title);
		}
	});

	it("resolves all-day dates to local midnight, stored as UTC", () => {
		const all = items();
		// Kuala Lumpur is UTC+8, so local midnight of the 20th is 16:00Z on the 19th.
		assert.equal(byTitle(all, "Assignment 1").dueAt, "2026-11-19T16:00:00.000Z");
		assert.equal(byTitle(all, "Quiz 2").dueAt, "2026-11-19T16:00:00.000Z");
		assert.equal(byTitle(all, "Tugasan 3").dueAt, "2026-12-04T16:00:00.000Z");
		assert.equal(byTitle(all, "Peperiksaan akhir").dueAt, "2027-01-09T16:00:00.000Z");
		assert.equal(byTitle(all, "Kuiz 1").dueAt, "2027-02-03T16:00:00.000Z");
	});

	it("reads Arabic-Indic digits through the segment-22 normalizer", () => {
		const arabic = byTitle(items(), "واجب 1");
		assert.equal(arabic.dueAt, "2026-11-19T16:00:00.000Z");
		assert.equal(arabic.weightPct, 10);
	});

	it("reads Week N against the reference date (the course term start)", () => {
		const all = items();
		const weekOne = byTitle(all, "Course introduction");
		assert.equal(weekOne.week, 1);
		assert.equal(weekOne.dueAt, "2026-08-02T16:00:00.000Z", "week 1 = the reference date");
		const proposal = byTitle(all, "Project proposal");
		assert.equal(proposal.week, 5);
		assert.equal(proposal.dueAt, "2026-08-30T16:00:00.000Z", "week 5 = reference + 4 weeks");
		const weekOnly = byTitle(all, "Week 3");
		assert.equal(weekOnly.week, 3);
		assert.equal(weekOnly.dueAt, "2026-08-16T16:00:00.000Z");
	});

	it("reads percentages, a separate percentage column, weight: N and (N marks)", () => {
		const all = items();
		assert.equal(byTitle(all, "Assignment 1").weightPct, 20);
		assert.equal(byTitle(all, "Quiz 2").weightPct, 15, "a percentage in its own table column");
		assert.equal(byTitle(all, "Tugasan 3").weightPct, 25);
		assert.equal(byTitle(all, "Project proposal").weightPct, 10);
		assert.equal(byTitle(all, "Kuiz 1").weightPct, 5);
		assert.equal(byTitle(all, "Peperiksaan akhir").maxScore, 40);
		assert.equal(byTitle(all, "Midterm test").maxScore, 20);
	});

	it("never treats a year or a page number as a weight", () => {
		const assignment = byTitle(items(), "Assignment 5 — 2026 — 2026 pages");
		assert.equal(assignment.weightPct, null);
		assert.equal(assignment.maxScore, null);
		assert.equal(byTitle(items(), "Read pages 12-20").weightPct, null);
	});
});

describe("extractPlan — dates", () => {
	it("uses the due marker when a line has two dates", () => {
		const released = byTitle(items("Assignment 4 released 1/11, due 20/11"), "Assignment 4 released");
		assert.equal(released.dueAt, "2026-11-19T16:00:00.000Z");
	});

	it("uses the later date when a line has two dates and no due marker", () => {
		const later = byTitle(items("Assignment 6 — 1/11 — 20/11"), "Assignment 6");
		assert.equal(later.dueAt, "2026-11-19T16:00:00.000Z");
	});

	it("keeps a yearless date in the reference year", () => {
		const item = byTitle(items("Assignment 7 — 5 March — 10%"), "Assignment 7");
		assert.equal(item.dueAt, "2026-03-04T16:00:00.000Z");
	});
});

describe("extractPlan — honesty", () => {
	it("invents neither a date nor a weight and marks the row low", () => {
		const item = byTitle(items("Assignment 5 — 2026 — 2026 pages"), "Assignment 5 — 2026 — 2026 pages");
		assert.equal(item.dueAt, null);
		assert.equal(item.weightPct, null);
		assert.equal(item.confidence, "low");
	});

	it("marks a dated assessment with no weight low, and a complete row high", () => {
		assert.equal(byTitle(items(), "امتحان نصف الفصل").confidence, "low");
		assert.equal(byTitle(items(), "Assignment 1").confidence, "high");
	});

	it("skips headings and prose with nothing readable", () => {
		const all = items("Course information\nInstructor: Dr Nur\nOffice hours: Tuesday");
		assert.equal(all.length, 0);
	});

	it("pins the segment anchor as provenance", () => {
		const plan = extractPlan(
			[
				{ anchor: "p1", label: "page 1", text: "Quiz 1 — 3/12 — 10%" },
				{ anchor: "p2", label: "page 2", text: "Assignment 2 — 4/12 — 20%" },
			],
			{ now: NOW, timeZone: ZONE },
		);
		assert.deepEqual(
			plan.map((item) => item.sourceAnchor),
			["p1", "p2"],
		);
	});
});

describe("extractPlan — determinism and scripts", () => {
	it("is deterministic for the same segments and clock", () => {
		assert.deepEqual(items(), items());
	});

	it("does not crash on Bangla or Chinese text that looks like a plan", () => {
		const text = [
			"সপ্তাহ ১ — কোর্স পরিচিতি",
			"অ্যাসাইনমেন্ট ১ — ২০/১১ — ২০%",
			"第一周 — 课程介绍",
			"作业 1 — 2026 年 11 月 20 日 — 20%",
		].join("\n");
		assert.doesNotThrow(() => items(text));
		const plan = items(text);
		// Nothing here names an English/Malay/Arabic assessment word or a
		// readable date, so the extractor stays quiet instead of guessing.
		for (const item of plan) {
			assert.equal(item.dueAt, null);
			assert.equal(item.confidence, "low");
		}
	});
});
