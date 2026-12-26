/**
 * Segment 09 · task 09.1 — projects, sections, labels and saved views.
 *
 * The store rules are exercised through the server functions only (never raw
 * SQL for seeding), so the invariants — one-level nesting, a section belongs
 * to a project, a project holding tasks is only deleted with cascade (and
 * then archives them), labels are unique by lowercase name, a saved view
 * round-trips its opaque config, pinned order is stable — are the ones the
 * routes and the UI will meet.
 *
 * Hermetic like every waffle test: LH_DATA_DIR before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-projects-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { WaffleNotFoundError, WaffleValidationError, createEntry } = await import(
	"../src/server/waffle/entries.ts"
);
const { subscribe } = await import("../src/core/events.ts");
const projects = await import("../src/server/waffle/projects.ts");
const labels = await import("../src/server/waffle/labels.ts");
const views = await import("../src/server/waffle/views.ts");

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
}

beforeEach(freshDb);

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function count(table: "projects" | "sections" | "tags" | "saved_views" | "activity"): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

/** Seed a task the only way the design allows after 05: a capture. */
function captureTask(text: string): { id: string; projectId: string | null } {
	const result = createEntry({ text, idempotencyKey: `seed-${text}-${Math.random()}`, now: NOW });
	assert.ok(result.task, "the seed capture must be actionable");
	return { id: result.task.id, projectId: result.task.projectId };
}

const NOW = new Date("2026-11-01T02:00:00.000Z");

describe("projects", () => {
	it("nests exactly one level and a child may not have a child", () => {
		const root = projects.createProject({ name: "School", kind: "area" });
		const child = projects.createProject({ name: "CS101", parentId: root.id });

		assert.equal(child.parentId, root.id);
		assert.equal(root.kind, "area");
		assert.equal(child.kind, "project", "a nested row is always a project");
		assert.equal(projects.getProject(child.id)?.parentId, root.id);

		assert.throws(
			() => projects.createProject({ name: "Lecture 1", parentId: child.id }),
			WaffleValidationError,
			"a child cannot have a child",
		);
		assert.equal(count("projects"), 2);
	});

	it("requires a parent that exists", () => {
		assert.throws(
			() => projects.createProject({ name: "Orphan", parentId: "missing" }),
			WaffleNotFoundError,
		);
	});

	it("lists roots and children, archived rows excluded", () => {
		const root = projects.createProject({ name: "Home" });
		projects.createProject({ name: "Errands", parentId: root.id });
		const trash = projects.createProject({ name: "Trash" });
		projects.deleteProject(trash.id);

		const listed = projects.listProjects();
		assert.deepEqual(
			listed.map((project) => project.name),
			["Home", "Errands"],
		);
		assert.ok(projects.listProjects({ parentId: root.id }).every((p) => p.parentId === root.id));
	});

	it("refuses to delete a project that still holds tasks, unless cascade", () => {
		const project = projects.createProject({ name: "Groceries" });
		const task = captureTask("buy milk tomorrow #Groceries");
		assert.equal(task.projectId, project.id, "the parser resolved the project by name");

		assert.throws(() => projects.deleteProject(project.id), WaffleValidationError);
		assert.equal(
			(projects.getProject(project.id)?.archivedAt ?? null),
			null,
			"a refused delete changes nothing",
		);

		projects.deleteProject(project.id, { cascade: true });
		assert.notEqual(projects.getProject(project.id)?.archivedAt ?? null, null);
		const rows = waffleDb().prepare("SELECT archived_at FROM tasks WHERE id = ?").all(task.id) as {
			archived_at: string | null;
		}[];
		assert.equal(rows.length, 1, "cascade archives, it never hard-deletes");
		assert.notEqual(rows[0]?.archived_at ?? null, null);
	});

	it("deleting a project removes its sections", () => {
		const project = projects.createProject({ name: "Thesis" });
		projects.createSection({ projectId: project.id, name: "To read" });
		projects.deleteProject(project.id);
		assert.equal(count("sections"), 0);
	});

	it("writes one activity row and emits one waffle-changed per mutation", () => {
		const events: ServerEvent[] = [];
		const off = subscribe((event) => events.push(event));
		try {
			const activityBefore = count("activity");
			const project = projects.createProject({ name: "One write" });
			assert.equal(count("activity"), activityBefore + 1);
			projects.updateProject(project.id, { name: "Renamed" });
			assert.equal(count("activity"), activityBefore + 2);
			assert.deepEqual(
				events.map((event) => event.type),
				["waffle-changed", "waffle-changed"],
			);
		} finally {
			off();
		}
	});
});

describe("sections", () => {
	it("belongs to one project and needs that project to exist", () => {
		const project = projects.createProject({ name: "Work" });
		const section = projects.createSection({ projectId: project.id, name: "Now" });
		assert.equal(section.projectId, project.id);
		assert.deepEqual(
			projects.listSections(project.id).map((row) => row.name),
			["Now"],
		);

		assert.throws(
			() => projects.createSection({ projectId: "missing", name: "Nope" }),
			WaffleNotFoundError,
		);
	});
});

describe("labels", () => {
	it("is unique by lowercase name", () => {
		const work = labels.createLabel({ name: "Work" });
		assert.equal(work.name, "Work");
		assert.throws(() => labels.createLabel({ name: "work" }), WaffleValidationError);
		assert.equal(count("tags"), 1);
		assert.throws(() => labels.createLabel({ name: "  WORK " }), WaffleValidationError);
	});

	it("stores an optional hex colour and rejects a non-hex one", () => {
		const label = labels.createLabel({ name: "Urgent", color: "#f5b841" });
		assert.equal(label.color, "#f5b841");
		assert.throws(() => labels.createLabel({ name: "Wrong", color: "orange" }), WaffleValidationError);
	});

	it("lists by name and is case-insensitively unique after a rename", () => {
		labels.createLabel({ name: "Beta" });
		const alpha = labels.createLabel({ name: "Alpha" });
		assert.deepEqual(
			labels.listLabels().map((label) => label.name),
			["Alpha", "Beta"],
		);
		assert.throws(() => labels.updateLabel(alpha.id, { name: "beta" }), WaffleValidationError);
	});
});

describe("saved views", () => {
	it("round-trips an opaque config", () => {
		const config = {
			filters: { project: "p1", labels: ["l1"], priorities: [1, 2], text: "essay" },
			sort: "due",
			group: "project",
		};
		const created = views.createView({ name: "Essays", surface: "tasks", config });
		assert.deepEqual(created.config, config);
		assert.deepEqual(views.listViews()[0]?.config, config);
	});

	it("only allows the two surfaces", () => {
		assert.throws(
			() => views.createView({ name: "Bad", surface: "calendar", config: {} }),
			WaffleValidationError,
		);
	});

	it("keeps pinned order stable across listings", () => {
		const a = views.createView({ name: "A", surface: "tasks", config: {}, pinned: true });
		const unpinned = views.createView({ name: "B", surface: "tasks", config: {} });
		const c = views.createView({ name: "C", surface: "entries", config: {}, pinned: true });

		const first = views.listViews().map((view) => view.name);
		const second = views.listViews().map((view) => view.name);
		assert.deepEqual(first, second, "listing is deterministic");
		assert.deepEqual(first, ["A", "C", "B"], "pinned first (creation order), then the rest");

		// A pinned view moved before another keeps its new place.
		views.updateView(c.id, { beforeId: a.id });
		assert.deepEqual(
			views.listViews().map((view) => view.name),
			["C", "A", "B"],
		);
		assert.equal(views.getView(unpinned.id)?.pinned, false);
	});

	it("updates and deletes a view", () => {
		const view = views.createView({ name: "Old", surface: "tasks", config: { a: 1 } });
		const updated = views.updateView(view.id, { name: "New", config: { b: 2 }, pinned: true });
		assert.equal(updated.name, "New");
		assert.deepEqual(updated.config, { b: 2 });
		assert.equal(updated.pinned, true);

		views.deleteView(view.id);
		assert.equal(views.getView(view.id), null);
		assert.equal(count("saved_views"), 0);
	});
});
