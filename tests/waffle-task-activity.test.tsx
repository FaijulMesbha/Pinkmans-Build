/**
 * Segment 26 · task 26.4 — the task activity history.
 *
 * The drawer used to take an `activity` prop the connected surfaces never
 * fed. This route is the missing read: the task's own `activity` rows,
 * newest first and capped, read-only (no event, no write). The render pins
 * prove the block the drawer now feeds from it.
 *
 * Hermetic: LH_DATA_DIR is set before the first import; handlers are driven
 * directly (Request in, Response out).
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-task-activity-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { createTask, completeTask } = await import("../src/server/waffle/tasks.ts");
const activityRoute = await import("../app/api/waffle/tasks/[id]/activity/route.ts");
const { TaskActivityList, TaskDrawer, taskActivityLabel } = await import(
	"../components/waffle/task-drawer.tsx"
);
type ViewTask = import("../src/core/index.ts").ViewTask;
type TaskActivity = import("../components/waffle/task-drawer.tsx").TaskActivity;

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

function withId(id: string): { params: Promise<{ id: string }> } {
	return { params: Promise.resolve({ id }) };
}

async function readActivity(taskId: string): Promise<Response> {
	return activityRoute.GET(
		new Request(`http://localhost/api/waffle/tasks/${taskId}/activity`),
		withId(taskId),
	);
}

function activityCount(): number {
	const row = waffleDb().prepare("SELECT COUNT(*) AS n FROM activity").get() as { n: number };
	return row.n;
}

const ACTIVITY: TaskActivity[] = [
	{ at: "2026-11-01T09:00:00.000Z", kind: "task.completed" },
	{ at: "2026-11-01T04:00:00.000Z", kind: "task.created" },
];

const task = (over: Partial<ViewTask> = {}): ViewTask => ({
	id: "task-1",
	projectId: null,
	sectionId: null,
	parentId: null,
	entryId: null,
	title: "Call the dentist",
	notes: "",
	dueAt: null,
	dueHasTime: false,
	dueTimezone: null,
	deadlineAt: null,
	durationMin: null,
	priority: 4,
	recurrenceRule: null,
	recurrenceMode: null,
	recurrenceDtstart: null,
	completedAt: null,
	completedCount: 0,
	uncompletable: false,
	orderKey: "a0",
	createdAt: "2026-11-01T04:00:00.000Z",
	updatedAt: "2026-11-01T04:00:00.000Z",
	archivedAt: null,
	meta: {},
	...over,
});

describe("GET /api/waffle/tasks/:id/activity (26.4)", () => {
	it("returns the task's rows newest first and writes nothing", async () => {
		const created = createTask({
			title: "Call the dentist",
			idempotencyKey: "activity-1",
			now: new Date("2026-11-01T02:00:00.000Z"),
		});
		completeTask(created.id, {
			idempotencyKey: "activity-1-done",
			now: new Date("2026-11-01T03:00:00.000Z"),
		});
		const before = activityCount();

		const response = await readActivity(created.id);
		assert.equal(response.status, 200);
		const rows = (await response.json()) as TaskActivity[];
		assert.ok(Array.isArray(rows), "a bare list, like the other list reads");
		const kinds = rows.map((row) => row.kind);
		assert.ok(kinds.includes("task.created"), kinds.join(","));
		assert.ok(kinds.includes("task.completed"), kinds.join(","));
		assert.equal(rows[0]?.kind, "task.completed", "newest first");
		assert.deepEqual(Object.keys(rows[0] ?? {}).sort(), ["at", "kind"]);
		assert.equal(activityCount(), before, "the read writes no activity row");
	});

	it("caps the page", async () => {
		const created = createTask({ title: "Many edits", idempotencyKey: "activity-cap" });
		// The store caps at 50; seeding more rows than that is the honest way to
		// pin the LIMIT without a mutable server. The rows share an instant; the
		// id tie-break keeps the order deterministic.
		const insert = waffleDb().prepare(
			"INSERT INTO activity (id, at, device_id, kind, entity_type, entity_id, payload) VALUES (?, ?, NULL, ?, 'task', ?, '{}')",
		);
		for (let index = 0; index < 60; index += 1) {
			insert.run(`act-${String(index).padStart(3, "0")}`, "2026-11-01T05:00:00.000Z", "task.updated", created.id);
		}
		const rows = (await (await readActivity(created.id)).json()) as TaskActivity[];
		assert.equal(rows.length, 50);
	});

	it("404s an unknown task id", async () => {
		const response = await readActivity("does-not-exist");
		assert.equal(response.status, 404);
		const body = (await response.json()) as { error: string };
		assert.equal(body.error, "task not found");
	});
});

describe("the drawer renders the history (26.4)", () => {
	it("labels the store's kinds in human text", () => {
		assert.equal(taskActivityLabel("task.created"), "Created");
		assert.equal(taskActivityLabel("task.completed"), "Completed");
		assert.equal(taskActivityLabel("task.auto-reminder"), "Reminder set");
		assert.equal(taskActivityLabel("task.custom-thing"), "Custom thing");
	});

	it("renders each row's local stamp and label", () => {
		const html = renderToStaticMarkup(<TaskActivityList rows={ACTIVITY} />);
		assert.ok(html.includes('data-testid="task-drawer-activity"'));
		assert.equal((html.match(/data-activity-kind=/g) ?? []).length, 2);
		assert.ok(html.includes(">Completed<") && html.includes(">Created<"));
		// 09:00 UTC is 17:00 in Asia/Kuala_Lumpur (the app's one zone).
		assert.ok(html.includes("17:00"), html);
	});

	it("says so quietly when there is no history", () => {
		const html = renderToStaticMarkup(<TaskActivityList rows={[]} />);
		assert.ok(html.includes("No activity yet."));
	});

	it("the task drawer feeds that block (the activity prop stays the test seam)", () => {
		const html = renderToStaticMarkup(<TaskDrawer task={task()} activity={ACTIVITY} />);
		assert.ok(html.includes('data-testid="task-drawer"'));
		assert.ok(html.includes('data-testid="task-drawer-activity"'));
		assert.ok(html.includes(">Completed<") && html.includes(">Created<"));
	});
});
