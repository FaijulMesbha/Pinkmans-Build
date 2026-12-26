/**
 * Segment 25 · task 25.4 — the study-plan preview panel.
 *
 * Presentational pins, no DOM: the rows (kind, title, date, weight, source
 * anchor), the QUIET low-confidence `?` (never red), a confirmed row frozen,
 * the "here is what I read" copy, the confirm payload carrying ONLY the
 * selected ids, the result line, and the panel sitting inside the Materials
 * tab below the material shelf.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Course, Material } from "../src/core/waffle/types.ts";
import { CoursePage } from "../components/waffle/academic/course-page.tsx";
import {
	StudyPlanPreview,
	buildConfirmPayload,
	buildStudyPlanUploadForm,
	confidenceMarker,
	confirmResultLine,
	planDateLabel,
	planKindLabel,
	planSummaryMeta,
	type StudyPlanItemView,
	type StudyPlanSummaryView,
} from "../components/waffle/academic/study-plan-panel.tsx";

const render = (element: React.ReactElement): string => renderToStaticMarkup(element);

function item(over: Partial<StudyPlanItemView> = {}): StudyPlanItemView {
	return {
		id: "i-1",
		materialId: "m-1",
		kind: "assessment",
		title: "Assignment 1",
		dueAt: "2026-11-19T16:00:00.000Z",
		week: null,
		weightPct: 20,
		maxScore: null,
		assessmentKind: "assignment",
		sourceAnchor: "p3",
		confidence: "high",
		createdEntityId: null,
		createdAt: "2026-11-01T00:00:00.000Z",
		updatedAt: "2026-11-01T00:00:00.000Z",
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

const preview = (over: Partial<React.ComponentProps<typeof StudyPlanPreview>> = {}) =>
	render(
		React.createElement(StudyPlanPreview, {
			planTitle: "LQAD 2002 syllabus",
			items: [item()],
			selected: [],
			onToggle: () => {},
			onEdit: () => {},
			onConfirm: () => {},
			...over,
		}),
	);

describe("study-plan preview — rows", () => {
	it("renders one editable row per preview item with its data columns", () => {
		const html = preview({
			items: [
				item(),
				item({
					id: "i-2",
					kind: "reading",
					title: "Read pages 12-20",
					dueAt: null,
					weightPct: null,
					assessmentKind: null,
					sourceAnchor: "p4",
					confidence: "low",
				}),
			],
			selected: ["i-1"],
		});
		assert.equal(html.match(/data-testid="study-plan-row"/gu)?.length, 2);
		assert.match(html, /data-kind="assessment"/u);
		assert.match(html, /data-kind="reading"/u);
		assert.match(html, /data-confidence="high"/u);
		assert.match(html, /data-confidence="low"/u);
		assert.match(html, /value="Assignment 1"/u);
		assert.match(html, /value="2026-11-20"/u, "the date input shows the local calendar day");
		assert.match(html, /value="20"/u, "the weight input shows the percentage");
		assert.match(html, /data-testid="study-plan-anchor"[^>]*>p3</u);
		assert.match(html, /Here is what I read — fix anything wrong, then confirm\./u);
	});

	it("marks low confidence with a mono ? and never with red", () => {
		const html = preview({
			items: [
				item(),
				item({ id: "i-2", title: "Assignment 2", confidence: "low", weightPct: null }),
			],
		});
		assert.equal(html.match(/data-testid="confidence-marker"/gu)?.length, 1);
		assert.match(html, /data-testid="confidence-marker"[^>]*>\?</u);
		assert.doesNotMatch(html, /text-destructive/u);
		assert.equal(confidenceMarker("low"), "?");
		assert.equal(confidenceMarker("high"), "");
	});

	it("freezes a confirmed row and keeps the selection empty for it", () => {
		const html = preview({
			items: [item({ id: "i-2", title: "Quiz 1", createdEntityId: "assessment-1" })],
		});
		assert.match(html, /data-created="true"/u);
		assert.match(html, /data-testid="study-plan-select"[^>]*disabled/u);
		assert.match(html, />created</u);
	});

	it("disables Confirm selected until a row is selected", () => {
		assert.match(preview({ selected: [] }), /data-testid="study-plan-confirm"[^>]*\sdisabled=""/u);
		const selected = preview({ selected: ["i-1"] });
		assert.doesNotMatch(selected, /data-testid="study-plan-confirm"[^>]*\sdisabled=""/u);
		assert.match(selected, /1 selected/u);
	});
});

describe("study-plan preview — builders", () => {
	it("sends only the selected ids in the confirm payload", () => {
		assert.deepEqual(buildConfirmPayload(["i-2", "i-1", "i-2", ""]), { itemIds: ["i-2", "i-1"] });
		assert.deepEqual(buildConfirmPayload([]), { itemIds: [] });
	});

	it("builds the upload body with the course, title and file", () => {
		const file = new File(["# plan"], "syllabus.md", { type: "text/markdown" });
		const form = buildStudyPlanUploadForm("c-1", file, " LQAD 2002 plan ");
		assert.equal(form.get("courseId"), "c-1");
		assert.equal(form.get("title"), "LQAD 2002 plan");
		assert.equal(form.get("file"), file);
		const untitled = buildStudyPlanUploadForm("c-1", file, "   ");
		assert.equal(untitled.get("title"), null, "a blank title is left to the server's file-name default");
	});

	it("formats dates, kinds, counts and the result line", () => {
		assert.equal(planDateLabel("2026-11-19T16:00:00.000Z"), "2026-11-20");
		assert.equal(planDateLabel(null), "No date");
			assert.equal(planKindLabel("assessment"), "Assessment");
		const summary: StudyPlanSummaryView = {
			id: "m-1",
			courseId: "c-1",
			kind: "study_plan",
			title: "Syllabus",
			language: null,
			originalName: "syllabus.md",
			filePath: "/tmp/x",
			textPath: "/tmp/x/text.md",
			bytes: 10,
			pages: 1,
			status: "parsed",
			parseError: null,
			createdAt: "2026-11-01T00:00:00.000Z",
			updatedAt: "2026-11-01T00:00:00.000Z",
			itemCount: 6,
			createdCount: 2,
		};
		assert.equal(planSummaryMeta(summary), "6 rows · 2 created");
		assert.equal(confirmResultLine(2, 1), "Created 2 rows. 1 was already created.");
		assert.equal(confirmResultLine(0, 3), "Created 0 rows. 3 were already created.");
		assert.equal(confirmResultLine(1, 0), "Created 1 row.");
	});
});

describe("the panel's place", () => {
	it("renders inside the Materials tab, below the material shelf", () => {
		const material = {
			id: "m-1",
			courseId: "c-1",
			kind: "book",
			title: "LQAD 2002",
			language: "ar",
			originalName: "lqad.pdf",
			filePath: "/tmp/x",
			textPath: "/tmp/x/text.md",
			bytes: 10,
			pages: 42,
			status: "parsed",
			parseError: null,
			createdAt: "2026-11-01T00:00:00.000Z",
			updatedAt: "2026-11-01T00:00:00.000Z",
		} satisfies Material;
		const html = render(
			React.createElement(CoursePage, {
				course: course(),
				term: null,
				initialTab: "materials",
				materials: React.createElement(
					"div",
					{ "data-testid": "materials-with-plan" },
					React.createElement("span", { "data-testid": "material-list" }, material.title),
					React.createElement(StudyPlanPreview, {
						planTitle: "Syllabus",
						items: [item()],
						selected: [],
						onToggle: () => {},
						onEdit: () => {},
						onConfirm: () => {},
					}),
				),
			}),
		);
		assert.match(html, /data-testid="tab-materials"/u);
		const list = html.indexOf('data-testid="material-list"');
		const plan = html.indexOf('data-testid="study-plan-preview"');
		assert.ok(list >= 0 && plan > list, "the preview sits below the material list");
	});

	it("the study plan says where it lives — a labelled section, not a hidden panel", () => {
		// The connected panel needs its event hub; read the source of truth
		// for the copy it renders (the same file the tab places).
		const source = fs.readFileSync(
			new URL("../components/waffle/academic/study-plan-panel.tsx", import.meta.url),
			"utf8",
		);
		assert.match(source, /Syllabus → a dated study plan/u, "the copy names the panel's work");
	});
});
