/**
 * Segment 10 · task 10.2 — the task drawer, the reminders editor and quick
 * add (design §8.4, §8.1).
 *
 * SSR render pins (the project's convention) plus the pure contracts that
 * make the drawer's behaviour honest without a DOM: the draft diff (save
 * ONCE, on blur/close), the reminder bodies the routes receive, the
 * subtask-create input, and the quick-add seam that reuses the capture
 * dialog instead of forking a second box.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	subtaskCreateInput,
	TaskDrawer,
	taskDraftFrom,
	taskDraftPatch,
	taskDrawerKeyAction,
} from "../components/waffle/task-drawer.tsx";
import {
	REMINDER_PRESETS,
	ReminderEditor,
	reminderCreateBody,
	reminderPresetBody,
} from "../components/waffle/reminder-editor.tsx";
import {
	QUICK_ADD_CHIP,
	QuickAddBody,
	quickAddEventName,
} from "../components/waffle/quick-add.tsx";
import { WAFFLE_KBD_QUICK_CAPTURE_EVENT, fetchCaptureVocab } from "../components/waffle/capture-dialog.tsx";
import { localDateTimeFields, VIEW_TIME_ZONE, type ViewTask } from "../src/core/waffle/view-model.ts";
import type { EntryMedia, Label, Project, Reminder, Section, Task } from "../src/core/waffle/types.ts";

/** Sun 1 Nov 2026, 12:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T04:00:00.000Z");

const task = (over: Partial<ViewTask> = {}): ViewTask => ({
	id: "task-1",
	projectId: "p-1",
	sectionId: "s-1",
	parentId: null,
	entryId: null,
	title: "Call the dentist",
	notes: "Ask about the 17:00 slot",
	dueAt: "2026-11-02T09:00:00.000Z",
	dueHasTime: true,
	dueTimezone: VIEW_TIME_ZONE,
	deadlineAt: "2026-11-04T09:00:00.000Z",
	durationMin: 45,
	priority: 2,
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
	labelIds: ["l-1"],
	reminders: [],
	...over,
});

const reminder = (over: Partial<Reminder> = {}): Reminder => ({
	id: "rem-1",
	taskId: "task-1",
	kind: "relative",
	triggerAt: null,
	offsetMin: 30,
	rrule: null,
	rruleDtstart: null,
	placeLabel: null,
	latitude: null,
	longitude: null,
	radiusM: null,
	enabled: true,
	nextFireAt: null,
	nextFireOccurrence: null,
	snoozedUntil: null,
	lastFiredAt: null,
	fireCount: 0,
	createdAt: "2026-11-01T00:00:00.000Z",
	updatedAt: "2026-11-01T00:00:00.000Z",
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

const section: Section = { id: "s-1", projectId: "p-1", name: "Week 1", sort: null };
const label: Label = { id: "l-1", name: "campus", color: null };
const image: EntryMedia = {
	id: "img-1",
	ownerType: "task",
	ownerId: "task-1",
	kind: "image",
	path: "/tmp/img.jpg",
	mime: "image/jpeg",
	bytes: 1024,
	durationMs: null,
	ocrText: null,
	transcript: null,
	ocrState: "done",
	createdAt: "2026-11-01T00:00:00.000Z",
};

function drawerMarkup(over: Partial<React.ComponentProps<typeof TaskDrawer>> = {}): string {
	return renderToStaticMarkup(
		<TaskDrawer
			task={task({ reminders: [reminder({ offsetMin: 60 }), reminder({ id: "rem-2", kind: "absolute", offsetMin: null, triggerAt: "2026-11-01T09:00:00.000Z" })] })}
			projects={[project]}
			sections={[section]}
			labels={[label]}
			subtasks={[task({ id: "sub-1", parentId: "task-1", title: "Find the card" })]}
			media={[image]}
			activity={[{ at: "2026-11-01T02:00:00.000Z", kind: "task.created", label: "Created" }]}
			now={NOW}
			onSave={() => {}}
			onClose={() => {}}
			onComplete={() => {}}
			onDelete={() => {}}
			onDuplicate={() => {}}
			onAddSubtask={() => {}}
			onRemoveSubtask={() => {}}
			onAddReminder={() => {}}
			onRemoveReminder={() => {}}
			{...over}
		/>,
	);
}

function tagOf(html: string, testid: string): string {
	const index = html.indexOf(`data-testid="${testid}"`);
	assert.ok(index >= 0, `missing ${testid}`);
	return html.slice(html.lastIndexOf("<", index), html.indexOf(">", index) + 1);
}

function inputValue(html: string, testid: string): string | null {
	const index = html.indexOf(`data-testid="${testid}"`);
	if (index < 0) return null;
	const tag = html.slice(html.lastIndexOf("<", index), html.indexOf(">", index) + 1);
	const match = /value="([^"]*)"/.exec(tag);
	return match === null ? null : (match[1] ?? null);
}

describe("the drawer's draft (design §8.4: saves once, on blur/close)", () => {
	it("maps every field from the task", () => {
		assert.deepEqual(taskDraftFrom(task()), {
			title: "Call the dentist",
			notes: "Ask about the 17:00 slot",
			projectId: "p-1",
			sectionId: "s-1",
			labelIds: ["l-1"],
			priority: 2,
			dueDay: "2026-11-02",
			dueClock: "17:00",
			deadlineDay: "2026-11-04",
			deadlineClock: "17:00",
			durationMin: "45",
		});
	});

	it("returns no patch when nothing changed — a blur is not a write", () => {
		const original = task();
		assert.equal(taskDraftPatch(original, taskDraftFrom(original)), null);
	});

	it("folds every edited field into ONE patch", () => {
		const original = task();
		const draft = {
			...taskDraftFrom(original),
			title: "  Call the dentist back  ",
			notes: "New note",
			priority: 1 as const,
			labelIds: ["l-1", "l-2"],
		};
		assert.deepEqual(taskDraftPatch(original, draft), {
			title: "Call the dentist back",
			notes: "New note",
			labelIds: ["l-1", "l-2"],
			priority: 1,
		});
	});

	it("clears a due date to null and keeps an all-day date all-day", () => {
		const original = task();
		const cleared = taskDraftPatch(original, { ...taskDraftFrom(original), dueDay: "" });
		assert.deepEqual(cleared, { dueAt: null, dueHasTime: false, dueTimezone: null });

		const allDay = taskDraftPatch(original, { ...taskDraftFrom(original), dueClock: "" });
		assert.deepEqual(allDay, {
			dueAt: "2026-11-01T16:00:00.000Z",
			dueHasTime: false,
			dueTimezone: null,
		});
	});

	it("keeps the local clock in Kuala Lumpur when the day or time moves", () => {
		const original = task();
		const patch = taskDraftPatch(original, {
			...taskDraftFrom(original),
			dueDay: "2026-11-07",
			dueClock: "09:30",
		});
		assert.deepEqual(patch, {
			dueAt: "2026-11-07T01:30:00.000Z",
			dueHasTime: true,
			dueTimezone: VIEW_TIME_ZONE,
		});
	});

	it("moves the deadline and parses a duration", () => {
		const original = task();
		const patch = taskDraftPatch(original, {
			...taskDraftFrom(original),
			deadlineDay: "2026-11-05",
			deadlineClock: "",
			durationMin: "90",
		});
		assert.deepEqual(patch, {
			deadlineAt: "2026-11-04T16:00:00.000Z",
			durationMin: 90,
		});
	});

	it("Escape saves and closes; every other key is the field's", () => {
		assert.equal(taskDrawerKeyAction({ key: "Escape" }), "save-close");
		assert.equal(taskDrawerKeyAction({ key: "Enter" }), null);
		assert.equal(taskDrawerKeyAction({ key: "a" }), null);
	});
});

describe("the drawer renders every §8.4 field", () => {
	it("title, notes, project/section, labels, priority, due, deadline, duration", () => {
		const html = drawerMarkup();
		assert.ok(html.includes('data-testid="task-drawer"'));
		assert.equal(inputValue(html, "task-drawer-title"), "Call the dentist");
		assert.ok(html.includes('data-testid="task-drawer-notes"'));
		assert.ok(html.includes("Math 201") && html.includes("Week 1"));
		assert.ok(html.includes('data-testid="task-drawer-label-l-1"'));
		assert.ok(/data-testid="task-drawer-label-l-1"[^>]*checked/.test(html));
		assert.ok(/data-testid="task-drawer-priority-2"[^>]*aria-pressed="true"/.test(html));
		assert.equal(inputValue(html, "task-drawer-due-day"), "2026-11-02");
		assert.equal(inputValue(html, "task-drawer-due-clock"), "17:00");
		assert.equal(inputValue(html, "task-drawer-deadline-day"), "2026-11-04");
		assert.equal(inputValue(html, "task-drawer-duration"), "45");
	});

	it("reminders in human text, subtasks, attachments and activity", () => {
		const html = drawerMarkup();
		assert.ok(html.includes("1 h before"));
		assert.ok(html.includes("at 17:00"));
		assert.ok(html.includes('data-testid="task-drawer-subtask-sub-1"'));
		assert.ok(html.includes('data-testid="task-drawer-subtask-add"'));
		assert.ok(html.includes('/api/waffle/media/img-1'));
		assert.ok(html.includes("Created"));
	});

	it("a complete / uncomplete state, duplicate, delete, and a full-width mobile drawer", () => {
		const open = drawerMarkup();
		assert.ok(open.includes('data-testid="task-drawer-complete"'));
		assert.ok(open.includes(">Complete<"));
		assert.ok(open.includes('data-testid="task-drawer-duplicate"'));
		assert.ok(open.includes('data-testid="task-drawer-delete"'));

		const done = drawerMarkup({ task: task({ completedAt: "2026-11-01T03:00:00.000Z" }) });
		assert.ok(done.includes(">Uncomplete<"));

		const tag = tagOf(open, "task-drawer");
		assert.ok(tag.includes("w-full") && tag.includes("sm:w-[420px]"), "full width at 390 px");
	});

	it("renders nothing without a task", () => {
		assert.equal(drawerMarkup({ task: null }), "");
	});
});

describe("the reminders editor", () => {
	it("lists reminders in human text and offers the presets", () => {
		const html = renderToStaticMarkup(
			<ReminderEditor
				taskId="task-1"
				reminders={[
					reminder({ offsetMin: 30 }),
					reminder({ id: "rem-2", kind: "absolute", offsetMin: null, triggerAt: "2026-11-02T09:00:00.000Z" }),
				]}
				now={NOW}
				onAdd={() => {}}
				onRemove={() => {}}
			/>,
		);
		assert.ok(html.includes('data-testid="reminder-editor"'));
		assert.ok(html.includes("30 min before"));
		assert.ok(html.includes("tomorrow at 17:00"));
		assert.equal((html.match(/data-testid="reminder-remove"/g) ?? []).length, 2);
		for (const preset of REMINDER_PRESETS) assert.ok(html.includes(preset.label), preset.label);
	});

	it("builds the route bodies (relative + absolute) the store expects", () => {
		assert.deepEqual(reminderCreateBody("task-1", { kind: "relative", offsetMin: 30 }), {
			taskId: "task-1",
			kind: "relative",
			offsetMin: 30,
		});
		const thirty = REMINDER_PRESETS.find((preset) => preset.offsetMin === 30);
		assert.ok(thirty !== undefined);
		assert.deepEqual(reminderPresetBody("task-1", thirty), {
			taskId: "task-1",
			kind: "relative",
			offsetMin: 30,
		});
		assert.deepEqual(
			reminderCreateBody("task-1", { kind: "absolute", day: "2026-11-02", clock: "17:00" }),
			{ taskId: "task-1", kind: "absolute", triggerAt: "2026-11-02T09:00:00.000Z" },
		);
	});
});

describe("subtasks — one level under the parent", () => {
	it("creates a subtask input pointing at the parent", () => {
		assert.deepEqual(subtaskCreateInput("task-1", "  Find the card  "), {
			parentId: "task-1",
			title: "Find the card",
		});
		assert.equal(subtaskCreateInput("task-1", "   "), null);
	});
});

describe("quick add — the same box as capture, Task preselected", () => {
	it("preselects the Task chip in the capture dialog body", () => {
		const html = renderToStaticMarkup(<QuickAddBody />);
		assert.equal(QUICK_ADD_CHIP, "capture");
		assert.ok(html.includes('data-testid="capture-dialog"'));
		assert.ok(/data-testid="capture-chip-capture"[^>]*aria-pressed="true"/.test(html));
		assert.ok(html.includes("Capture anything"));
	});

	it("announces the same keyboard event the registry dispatches", () => {
		assert.equal(quickAddEventName(), WAFFLE_KBD_QUICK_CAPTURE_EVENT);
		assert.equal(quickAddEventName(), "lh:kbd-quick-add");
	});
});

describe("the capture dialog's vocabulary extension (segment 10)", () => {
	const stub = (async (url: string) => {
		if (String(url).includes("/projects")) {
			return Response.json([{ id: "p-1", name: "Math 201", archivedAt: null }]);
		}
		return Response.json([{ id: "l-1", name: "campus" }]);
	}) as typeof fetch;

	it("reads the project and label vocabularies for the live preview", async () => {
		const vocab = await fetchCaptureVocab(stub);
		assert.deepEqual(vocab.projects, [{ id: "p-1", name: "Math 201" }]);
		assert.deepEqual(vocab.labels, [{ id: "l-1", name: "campus" }]);
	});

	it("a failed read is an empty vocabulary, never a thrown capture", async () => {
		const failing = (async () => {
			throw new Error("offline");
		}) as typeof fetch;
		assert.deepEqual(await fetchCaptureVocab(failing), { projects: [], labels: [] });
	});
});

describe("local date/time fields", () => {
	it("splits a UTC instant into the drawer's local day and clock", () => {
		assert.deepEqual(localDateTimeFields("2026-11-02T09:00:00.000Z"), {
			day: "2026-11-02",
			clock: "17:00",
		});
		assert.equal(localDateTimeFields(null), null);
	});
});
