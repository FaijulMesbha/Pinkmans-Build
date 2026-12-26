/**
 * The drawer's honesty guards (owner report, 2026-11-06).
 *
 * Three dead-control classes were reported on the live app: a button with no
 * handler that still looked live, a "before due" reminder offered on a task
 * with no due time (the store writes `nextFireAt: null`, so it could never
 * fire), and a write failure that vanished. These pins are SSR render checks;
 * the write path itself is covered by tests/waffle-write.test.ts.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TaskDrawer } from "../components/waffle/task-drawer.tsx";
import { VIEW_TIME_ZONE, type ViewTask } from "../src/core/waffle/view-model.ts";

const NOW = new Date("2026-11-06T04:00:00.000Z");

const task = (over: Partial<ViewTask> = {}): ViewTask => ({
	id: "task-1",
	projectId: null,
	sectionId: null,
	parentId: null,
	entryId: null,
	title: "6AM sunrise",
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
	orderKey: "w",
	createdAt: "2026-11-06T00:00:00.000Z",
	updatedAt: "2026-11-06T00:00:00.000Z",
	archivedAt: null,
	meta: {},
	labelIds: [],
	reminders: [],
	...over,
});

function attribute(markup: string, testid: string, name: string): string | null {
	const tag = markup.match(new RegExp(`<[^>]*data-testid="${testid}"[^>]*>`))?.[0] ?? null;
	if (tag === null) return null;
	return tag.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? null;
}

describe("an action the surface cannot perform is disabled, not dead", () => {
	it("Duplicate / Complete / Delete carry `disabled` when the surface passed no handler", () => {
		const html = renderToStaticMarkup(<TaskDrawer task={task()} now={NOW} onClose={() => {}} />);
		assert.equal(attribute(html, "task-drawer-duplicate", "disabled"), "");
		assert.equal(attribute(html, "task-drawer-complete", "disabled"), "");
		assert.equal(attribute(html, "task-drawer-delete", "disabled"), "");
	});

	it("the same buttons are live when the handlers exist", () => {
		const html = renderToStaticMarkup(
			<TaskDrawer
				task={task()}
				now={NOW}
				onClose={() => {}}
				onDuplicate={() => {}}
				onComplete={() => {}}
				onDelete={() => {}}
			/>,
		);
		assert.equal(attribute(html, "task-drawer-duplicate", "disabled"), null);
		assert.equal(attribute(html, "task-drawer-complete", "disabled"), null);
		assert.equal(attribute(html, "task-drawer-delete", "disabled"), null);
	});

	it("an unwired subtask add control is disabled too", () => {
		const html = renderToStaticMarkup(<TaskDrawer task={task()} now={NOW} onClose={() => {}} />);
		assert.equal(attribute(html, "task-drawer-subtask-add", "disabled"), "");
		assert.equal(attribute(html, "task-drawer-photo", "disabled"), "");
	});
});

describe("'before due' reminders need a due date", () => {
	it("a task with no due date disables the offsets and says why", () => {
		const html = renderToStaticMarkup(
			<TaskDrawer task={task()} now={NOW} onClose={() => {}} onAddReminder={() => {}} />,
		);
		assert.equal(attribute(html, "reminder-preset-30", "disabled"), "");
		assert.match(html, /data-testid="reminder-needs-due"/);
	});

	it("a task with a due date enables the offsets", () => {
		const html = renderToStaticMarkup(
			<TaskDrawer
				task={task({
					dueAt: "2026-11-07T22:00:00.000Z",
					dueHasTime: true,
					dueTimezone: VIEW_TIME_ZONE,
				})}
				now={NOW}
				onClose={() => {}}
				onAddReminder={() => {}}
			/>,
		);
		assert.equal(attribute(html, "reminder-preset-30", "disabled"), null);
		assert.doesNotMatch(html, /data-testid="reminder-needs-due"/);
	});

	it("without onAdd the editor says adding is unavailable, and shows no presets", () => {
		const html = renderToStaticMarkup(<TaskDrawer task={task()} now={NOW} onClose={() => {}} />);
		assert.match(html, /data-testid="reminder-readonly"/);
		assert.doesNotMatch(html, /data-testid="reminder-preset-30"/);
	});
});

describe("a failed write is visible", () => {
	it("renders the message in an alert line", () => {
		const html = renderToStaticMarkup(
			<TaskDrawer
				task={task()}
				now={NOW}
				onClose={() => {}}
				writeError="Could not reach the store — nothing was saved."
			/>,
		);
		assert.match(html, /data-testid="task-drawer-error"/);
		assert.match(html, /Could not reach the store/);
	});

	it("a notice renders only while there is no error", () => {
		const notice = renderToStaticMarkup(
			<TaskDrawer task={task()} now={NOW} onClose={() => {}} writeNotice="Duplicated." />,
		);
		assert.match(notice, /data-testid="task-drawer-notice"/);
		const both = renderToStaticMarkup(
			<TaskDrawer
				task={task()}
				now={NOW}
				onClose={() => {}}
				writeNotice="Duplicated."
				writeError="Nope."
			/>,
		);
		assert.doesNotMatch(both, /data-testid="task-drawer-notice"/);
		assert.match(both, /data-testid="task-drawer-error"/);
	});
});
