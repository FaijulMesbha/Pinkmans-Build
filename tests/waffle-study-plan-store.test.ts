/**
 * Segment 25 · task 25.2 — migration 3 and the study-plan store.
 *
 * Pinned: `SCHEMA_VERSION` is 4 and `study_plan_items` has exactly the
 * brief's columns plus its material index; an upload is a `materials` row
 * with `kind = 'study_plan'` and its parsed segments are extracted into
 * UNCONFIRMED preview rows (no assessment exists yet); `Week N` resolves
 * against the course term's start date; one preview row is editable; and a
 * row that was confirmed can no longer be edited.
 *
 * The data dir is a temp directory set before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-study-plan-store-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { SCHEMA_VERSION } = await import("../src/server/waffle/migrations.ts");
const academic = await import("../src/server/waffle/academic.ts");
const materials = await import("../src/server/waffle/materials.ts");
const store = await import("../src/server/waffle/study-plan.ts");

const NOW = new Date("2026-08-03T00:00:00.000Z"); // Monday, 08:00 in Kuala Lumpur
const TERM_START = "2026-08-03";

const SYLLABUS = `Week 1 — Course introduction
Assignment 1 — 20 November 2026 — 20%
Quiz 1 | Week 3 | 15%
Read pages 12-20
Assignment 2 — 2026 — 2026 pages
Banana`;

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

function seedCourse(): { termId: string; courseId: string } {
	const term = academic.createTerm({ name: "Semester 1", startDate: TERM_START, now: NOW });
	const course = academic.createCourse({
		termId: term.id,
		code: "LQAD 2002",
		title: "Arabic Reading",
		now: NOW,
	});
	return { termId: term.id, courseId: course.id };
}

async function upload(courseId: string, text = SYLLABUS) {
	return store.createStudyPlan(
		{
			courseId,
			title: "Syllabus",
			filename: "syllabus.md",
			mime: "text/markdown",
			bytes: new TextEncoder().encode(text),
		},
		{ now: NOW },
	);
}

function count(table: "assessments" | "readings" | "tasks" | "study_plan_items"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

describe("migration 3 — study_plan_items", () => {
	it("is schema version 4 and creates the brief's table and index", () => {
		assert.equal(SCHEMA_VERSION, 4);
		waffleDb(); // applies every pending migration
		const columns = (
			waffleDb().prepare("PRAGMA table_info(study_plan_items)").all() as unknown as {
				name: string;
				type: string;
				notnull: number;
				pk: number;
			}[]
		).map((column) => column.name);
		assert.deepEqual(columns, [
			"id",
			"material_id",
			"kind",
			"title",
			"due_at",
			"week",
			"weight_pct",
			"max_score",
			"assessment_kind",
			"source_anchor",
			"confidence",
			"created_entity_id",
			"created_at",
			"updated_at",
		]);
		const index = waffleDb()
			.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
			.get("study_plan_items_material") as { name: string } | undefined;
		assert.equal(index?.name, "study_plan_items_material");
		const version = waffleDb()
			.prepare("SELECT MAX(version) AS version FROM schema_migrations")
			.get() as { version: number };
		assert.equal(version.version, 4);
	});
});

describe("createStudyPlan — upload, parse, extract (unconfirmed)", () => {
	it("stores a study_plan material and persists the preview without creating records", async () => {
		const { courseId } = seedCourse();
		const { plan, items } = await upload(courseId);

		assert.equal(plan.kind, "study_plan");
		assert.equal(plan.status, "parsed");
		assert.equal(plan.courseId, courseId);
		assert.equal(count("assessments"), 0, "no assessment may exist before confirm");
		assert.equal(count("readings"), 0);
		assert.equal(count("tasks"), 0);
		assert.equal(count("study_plan_items"), items.length);
		assert.ok(items.length >= 4);

		const assignment = items.find((item) => item.title === "Assignment 1");
		assert.ok(assignment);
		assert.equal(assignment.kind, "assessment");
		assert.equal(assignment.assessmentKind, "assignment");
		assert.equal(assignment.weightPct, 20);
		assert.equal(assignment.dueAt, "2026-11-19T16:00:00.000Z");
		assert.equal(assignment.confidence, "high");
		assert.equal(assignment.sourceAnchor, items[0]?.sourceAnchor);
		assert.equal(assignment.createdEntityId, null);

		const skipped = items.find((item) => item.title === "Banana");
		assert.equal(skipped, undefined, "prose with no plan data is not a row");
	});

	it("resolves Week N against the course term's start date, not the clock", async () => {
		const { courseId } = seedCourse();
		const { items } = await upload(courseId);
		const weekOne = items.find((item) => item.title === "Course introduction");
		const weekThree = items.find((item) => item.title === "Quiz 1");
		assert.equal(weekOne?.dueAt, "2026-08-02T16:00:00.000Z", "week 1 = term start, local midnight");
		assert.equal(weekThree?.week, 3);
		assert.equal(weekThree?.dueAt, "2026-08-16T16:00:00.000Z");
	});

	it("returns the same preview on an idempotent replay (nothing twice)", async () => {
		const { courseId } = seedCourse();
		const input = {
			courseId,
			title: "Syllabus",
			filename: "syllabus.md",
			mime: "text/markdown",
			bytes: new TextEncoder().encode(SYLLABUS),
		};
		const first = await store.createStudyPlan(input, { now: NOW, idempotencyKey: "upload-1" });
		const second = await store.createStudyPlan(input, { now: NOW, idempotencyKey: "upload-1" });
		assert.equal(second.plan.id, first.plan.id);
		assert.equal(count("study_plan_items"), first.items.length);
	});
});

describe("updateStudyPlanItem — the editable preview", () => {
	it("edits title, kind, date and weight before confirmation", async () => {
		const { courseId } = seedCourse();
		const { items } = await upload(courseId);
		const quiz = items.find((item) => item.title === "Quiz 1");
		assert.ok(quiz);
		const updated = store.updateStudyPlanItem(
			quiz.materialId,
			quiz.id,
			{ title: "Quiz 1 (moved)", dueAt: "2026-08-20", weightPct: 25, kind: "assessment" },
			{ now: NOW },
		);
		assert.equal(updated.title, "Quiz 1 (moved)");
		assert.equal(updated.dueAt, "2026-08-19T16:00:00.000Z", "a local date is stored at local midnight");
		assert.equal(updated.weightPct, 25);
		const reread = store.listStudyPlanItems(quiz.materialId).find((item) => item.id === quiz.id);
		assert.equal(reread?.title, "Quiz 1 (moved)");
	});

	it("rejects an unknown row and a weight outside 0–100", async () => {
		const { courseId } = seedCourse();
		const { plan, items } = await upload(courseId);
		const item = items[0];
		assert.ok(item);
		assert.throws(
			() => store.updateStudyPlanItem(plan.id, "nope", { title: "x" }),
			/not found|Unknown/iu,
		);
		assert.throws(
			() => store.updateStudyPlanItem(plan.id, item.id, { weightPct: 120 }),
			/weightPct/iu,
		);
	});

	it("freezes a row once it has been confirmed", async () => {
		const { courseId } = seedCourse();
		const { plan, items } = await upload(courseId);
		const item = items[0];
		assert.ok(item);
		const result = store.confirmStudyPlan(plan.id, [item.id], { now: NOW });
		assert.equal(result.created, 1);
		assert.throws(
			() => store.updateStudyPlanItem(plan.id, item.id, { title: "changed" }, { now: NOW }),
			/already confirmed/iu,
		);
	});
});
