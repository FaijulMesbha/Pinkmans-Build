/**
 * Segment 10 · task 10.3 — the board, drag and saved views (design §8.4).
 *
 * The board's grouping/drop arithmetic is pure and pinned here; the SSR pin
 * holds the markup (columns, cards, the mobile one-column seam). Drag itself
 * is pointer events in the component (no library): the pieces a test can
 * honestly prove without a DOM are the drop hit-test, the optimistic patch
 * and the ONE move request per drop. Saved views compile through the same
 * pure filter the list uses, so "a saved view filters exactly" is provable
 * end to end.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	applySectionMoves,
	boardColumns,
	BoardView,
	columnAtPoint,
	moveTaskOnBoard,
} from "../components/waffle/board-view.tsx";
import {
	SavedViews,
	createSavedView,
	isViewHidden,
	patchSavedView,
	reorderedViews,
	savedViewConfig,
	visibleSidebarViews,
	withHidden,
	withPinned,
} from "../components/waffle/saved-views.tsx";
import { applyTaskView, compileTaskView, VIEW_TIME_ZONE, type ViewTask } from "../src/core/waffle/view-model.ts";
import type { Label, Project, SavedView, Section, Task } from "../src/core/waffle/types.ts";

/** Sun 1 Nov 2026, 12:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T04:00:00.000Z");

const task = (over: Partial<ViewTask> = {}): ViewTask => ({
	id: "task-1",
	projectId: "p-1",
	sectionId: null,
	parentId: null,
	entryId: null,
	title: "A task",
	notes: "",
	dueAt: "2026-11-02T09:00:00.000Z",
	dueHasTime: true,
	dueTimezone: VIEW_TIME_ZONE,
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
	createdAt: "2026-11-01T00:00:00.000Z",
	updatedAt: "2026-11-01T00:00:00.000Z",
	archivedAt: null,
	meta: {},
	...over,
});

const section = (over: Partial<Section> = {}): Section => ({
	id: "s-1",
	projectId: "p-1",
	name: "Week 1",
	sort: null,
	...over,
});

const project: Project = {
	id: "p-1",
	parentId: null,
	kind: "project",
	name: "Math 201",
	color: "#3e63dd",
	sort: null,
	archivedAt: null,
	createdAt: "2026-11-01T00:00:00.000Z",
};

const label: Label = { id: "l-1", name: "campus", color: null };

const TASKS: ViewTask[] = [
	task({ id: "late", sectionId: "s-1", priority: 4, dueAt: "2026-11-02T12:00:00.000Z" }),
	task({ id: "big", sectionId: "s-1", priority: 1, dueAt: "2026-11-02T12:00:00.000Z" }),
	task({ id: "second", sectionId: "s-2", priority: 2 }),
	task({ id: "loose", sectionId: null, priority: 3 }),
];

const SECTIONS = [section(), section({ id: "s-2", name: "Week 2" })];

const savedView = (over: Partial<SavedView> = {}): SavedView => ({
	id: "v-1",
	name: "Math reading",
	surface: "tasks",
	config: { projectId: "p-1" },
	sort: "s0001",
	pinned: true,
	...over,
});

describe("the board's columns (design §8.4)", () => {
	it("are the sections in order, with an unsectioned bucket last", () => {
		const columns = boardColumns(TASKS, SECTIONS, { now: NOW });
		assert.deepEqual(
			columns.map((column) => [column.id, column.label]),
			[
				["s-1", "Week 1"],
				["s-2", "Week 2"],
				["", "No section"],
			],
		);
	});

	it("sorts each column by (priority, due time)", () => {
		const columns = boardColumns(TASKS, SECTIONS, { now: NOW });
		assert.deepEqual(
			columns[0]?.rows.map((row) => row.task.id),
			["big", "late"],
		);
	});

	it("renders one column per section plus cards, one column wide on mobile", () => {
		const html = renderToStaticMarkup(
			<BoardView
				tasks={TASKS}
				sections={[...SECTIONS, section({ id: "s-3", name: "Archive" })]}
				projects={[project]}
				labels={[label]}
				now={NOW}
			/>,
		);
		const root = html.slice(html.indexOf('data-testid="board"'));
		assert.ok(html.includes('data-testid="board"'));
		assert.equal((html.match(/data-testid="board-column"/g) ?? []).length, 4);
		assert.equal((html.match(/data-testid="task-row"/g) ?? []).length, 4);
		assert.ok(html.includes('data-section-id="s-1"') && html.includes('data-section-id="s-2"'));
		assert.ok(html.includes("No section"));
		assert.ok(html.includes("Empty."), "an empty column says so quietly");
		assert.ok(root.includes("flex-col") && root.includes("sm:flex-row"), "one column at 390 px");
		assert.ok(html.includes("sm:w-64"), "a fixed column width on a wide screen");
		assert.ok(html.includes("touch-pan-y"), "a finger keeps vertical scroll (segment 27.1: drag arms on long press)");
		assert.ok(html.includes("data-long-press"), "the long-press touch path is pinned on the card");
	});
});

describe("the drop rule", () => {
	const rects = [
		{ id: "s-1", left: 0, top: 0, right: 100, bottom: 500 },
		{ id: "s-2", left: 110, top: 0, right: 210, bottom: 500 },
	];

	it("finds the column containing the point", () => {
		assert.equal(columnAtPoint(rects, 50, 100), "s-1");
		assert.equal(columnAtPoint(rects, 150, 400), "s-2");
		assert.equal(columnAtPoint(rects, 105, 10), null, "the gutter is a no-op");
		assert.equal(columnAtPoint(rects, 500, 500), null, "outside the board is a no-op");
	});

	it("applies the optimistic patch without touching other tasks", () => {
		const moved = applySectionMoves(TASKS, { loose: "s-2" });
		assert.equal(moved.find((row) => row.id === "loose")?.sectionId, "s-2");
		assert.equal(moved.find((row) => row.id === "big")?.sectionId, "s-1");
		assert.equal(moved.length, TASKS.length);
	});
});

describe("the move write", () => {
	it("makes exactly ONE move request per drop", async () => {
		const calls: { url: string; init: RequestInit }[] = [];
		const fetchImpl = (async (url: string, init: RequestInit = {}) => {
			calls.push({ url: String(url), init });
			return Response.json({ id: "loose" });
		}) as typeof fetch;
		assert.equal(
			await moveTaskOnBoard("loose", { projectId: "p-1", sectionId: "s-2" }, fetchImpl),
			true,
		);
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.url, "/api/waffle/tasks/loose/move");
		assert.deepEqual(JSON.parse(String(calls[0]?.init.body)) as unknown, {
			projectId: "p-1",
			sectionId: "s-2",
		});
		assert.ok((new Headers(calls[0]?.init.headers).get("Idempotency-Key") ?? "").length > 0);
	});

	it("resolves false when the store refuses (the board rolls back)", async () => {
		const fetchImpl = (async () =>
			Response.json({ error: "offline" }, { status: 500 })) as unknown as typeof fetch;
		assert.equal(await moveTaskOnBoard("loose", { sectionId: "s-2" }, fetchImpl), false);
		const throwing = (async () => {
			throw new Error("offline");
		}) as unknown as typeof fetch;
		assert.equal(await moveTaskOnBoard("loose", { sectionId: "s-2" }, throwing), false);
	});
});

describe("a saved view filters exactly (design §8.4)", () => {
	const tasks = [
		task({ id: "a", title: "Read chapter 4", projectId: "p-1", priority: 1, dueAt: "2026-11-02T09:00:00.000Z" }),
		task({ id: "b", title: "Read chapter 5", projectId: "p-1", priority: 3, dueAt: "2026-11-09T09:00:00.000Z" }),
		task({ id: "c", title: "Buy milk", projectId: null, priority: 4 }),
	];

	it("compiles only the filter fields that are set", () => {
		assert.deepEqual(
			savedViewConfig({
				projectId: "p-1",
				labelIds: ["l-1"],
				priorities: [1],
				dueFrom: null,
				dueTo: null,
				q: "  chapter  ",
			}),
			{ projectId: "p-1", labelIds: ["l-1"], priorities: [1], q: "chapter" },
		);
		assert.deepEqual(
			savedViewConfig({ projectId: null, labelIds: [], priorities: [], dueFrom: null, dueTo: null, q: "" }),
			{},
		);
	});

	it("round-trips through the list's own compiler", () => {
		const config = savedViewConfig({
			projectId: "p-1",
			labelIds: [],
			priorities: [1],
			dueFrom: null,
			dueTo: null,
			q: "chapter",
		});
		assert.deepEqual(
			applyTaskView(tasks, compileTaskView(config)).map((row) => row.id),
			["a"],
		);
	});

	it("hidden lives in the opaque config; pinned stays pinned", () => {
		const view = savedView({ config: { projectId: "p-1" } });
		assert.equal(isViewHidden(view), false);
		const hidden = withHidden(view, true);
		assert.equal(isViewHidden(hidden), true);
		assert.equal(hidden.pinned, true, "hiding does not unpin");
		assert.deepEqual(withHidden(hidden, false).config, { projectId: "p-1" });
		assert.equal(withPinned(view, false).pinned, false);
	});

	it("the sidebar list is pinned, visible, in sort order", () => {
		const views = [
			savedView({ id: "v1", sort: "b" }),
			savedView({ id: "v2", sort: "a" }),
			savedView({ id: "v3", pinned: false, sort: "c" }),
			savedView({ id: "v4", config: { hidden: true }, sort: "d" }),
		];
		assert.deepEqual(visibleSidebarViews(views).map((view) => view.id), ["v2", "v1"]);
	});

	it("reorders locally before the same beforeId the store receives", () => {
		const views = [
			savedView({ id: "a", sort: "1" }),
			savedView({ id: "b", sort: "2" }),
			savedView({ id: "c", sort: "3" }),
		];
		assert.deepEqual(reorderedViews(views, "c", "a").map((view) => view.id), ["c", "a", "b"]);
		assert.deepEqual(reorderedViews(views, "a", null).map((view) => view.id), ["b", "c", "a"]);
		assert.deepEqual(reorderedViews(views, "missing", "a").map((view) => view.id), ["a", "b", "c"]);
	});
});

describe("the saved-view wire", () => {
	it("creates a pinned task view from the current filter in one POST", async () => {
		const calls: { url: string; init: RequestInit }[] = [];
		const fetchImpl = (async (url: string, init: RequestInit = {}) => {
			calls.push({ url: String(url), init });
			return Response.json(savedView({ id: "new" }));
		}) as typeof fetch;
		const created = await createSavedView(
			"  Math reading  ",
			{ projectId: "p-1", labelIds: [], priorities: [1], dueFrom: null, dueTo: null, q: "" },
			fetchImpl,
		);
		assert.equal(created?.id, "new");
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.url, "/api/waffle/views");
		assert.deepEqual(JSON.parse(String(calls[0]?.init.body)) as unknown, {
			name: "Math reading",
			surface: "tasks",
			config: { projectId: "p-1", priorities: [1] },
			pinned: true,
		});
		assert.ok((new Headers(calls[0]?.init.headers).get("Idempotency-Key") ?? "").length > 0);
		assert.equal(
			await createSavedView("   ", { projectId: null, labelIds: [], priorities: [], dueFrom: null, dueTo: null, q: "" }, fetchImpl),
			null,
			"a nameless view never reaches the wire",
		);
	});

	it("pins / hides / reorders with one PATCH", async () => {
		const calls: { url: string; init: RequestInit }[] = [];
		const fetchImpl = (async (url: string, init: RequestInit = {}) => {
			calls.push({ url: String(url), init });
			return Response.json({ ok: true });
		}) as typeof fetch;
		assert.equal(await patchSavedView("v-1", { pinned: false }, fetchImpl), true);
		assert.equal(await patchSavedView("v-1", { beforeId: "v-2" }, fetchImpl), true);
		assert.equal(calls.length, 2);
		assert.equal(calls[0]?.url, "/api/waffle/views/v-1");
		assert.deepEqual(JSON.parse(String(calls[0]?.init.body)) as unknown, { pinned: false });
		assert.deepEqual(JSON.parse(String(calls[1]?.init.body)) as unknown, { beforeId: "v-2" });
	});
});

describe("the saved-view manager renders", () => {
	it("lists views with pin/hide/reorder and the create form", () => {
		const html = renderToStaticMarkup(
			<SavedViews
				views={[savedView(), savedView({ id: "v-2", name: "Campus", pinned: false, config: { hidden: true } })]}
				filter={{ projectId: "p-1", labelIds: [], priorities: [], dueFrom: null, dueTo: null, q: "" }}
			/>,
		);
		assert.ok(html.includes('data-testid="saved-views"'));
		assert.equal((html.match(/data-testid="saved-view-row"/g) ?? []).length, 2);
		assert.ok(html.includes("Math reading") && html.includes("Campus"));
		assert.ok(html.includes('data-testid="saved-view-pin-v-1"'));
		assert.ok(html.includes('data-testid="saved-view-hide-v-2"'));
		assert.ok(html.includes('data-testid="saved-view-up-v-1"'));
		assert.ok(html.includes('data-testid="saved-view-create"'));
		assert.ok(html.includes("Save this filter as…"));
	});
});
