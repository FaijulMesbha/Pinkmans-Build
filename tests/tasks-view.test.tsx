/**
 * `/tasks` presentation pins (mounted 2026-11-01).
 *
 * SSR by the project's component-test convention: the pure view renders its
 * initial state, so the markup contract is pinned without a DOM. The connected
 * half (`app/tasks/page.tsx`) is the fetch wiring the other surfaces share.
 */
import React from "react";

(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { TasksView } from "../components/waffle/tasks-view.tsx";
import type { TaskRow, ViewTask } from "../src/core/waffle/view-model.ts";

const task = (over: Partial<ViewTask> = {}): ViewTask => ({
	id: "task-1",
	projectId: null,
	sectionId: null,
	parentId: null,
	entryId: null,
	title: "A task",
	notes: "",
	dueAt: "2026-11-01T09:00:00.000Z",
	dueHasTime: true,
	dueTimezone: "Asia/Kuala_Lumpur",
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

const row = (over: Partial<ViewTask> = {}): TaskRow => ({
	task: task(over),
	project: null,
	labels: [],
	dayKey: "2026-11-01",
	dayLabel: "Today",
	timeLabel: "17:00",
	overdue: false,
});

describe("TasksView — the open list", () => {
	it("renders the heading, the open/done counts and each row's title", () => {
		const html = renderToStaticMarkup(
			<TasksView
				rows={[row({ id: "a", title: "Study calculus" }), row({ id: "b", title: "Submit lab report" })]}
				openCount={2}
				doneCount={3}
			/>,
		);
		assert.ok(html.includes('data-testid="tasks"'), html);
		assert.ok(html.includes(">Tasks<"), html);
		assert.ok(html.includes("2 open · 3 done"), html);
		assert.ok(html.includes("Study calculus"), html);
		assert.ok(html.includes("Submit lab report"), html);
	});

	it("says so when there is nothing open", () => {
		const html = renderToStaticMarkup(<TasksView rows={[]} openCount={0} doneCount={0} />);
		assert.ok(html.includes("0 open · 0 done"), html);
		assert.ok(html.includes("Nothing open."), html);
	});

	it("passes the active row through to the list", () => {
		const html = renderToStaticMarkup(
			<TasksView rows={[row({ id: "a", title: "Focused task" })]} openCount={1} activeId="a" />,
		);
		assert.ok(html.includes("Focused task"), html);
		assert.ok(/data-active|aria-current/.test(html), html);
	});
});
