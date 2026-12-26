/**
 * Segment 10 · task 10.1 — the pure Today view model (design §8.3).
 *
 * This is where every sorting/grouping/filtering decision lives, so the
 * components render and never decide. The clock and the timezone are
 * arguments (design §7.1): all fixtures are anchored at Sun 1 Nov 2026,
 * 12:00 in Asia/Kuala_Lumpur (04:00 UTC).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	applyTaskView,
	buildToday,
	compileTaskView,
	humanDayLabel,
	isOverdue,
	localDayKey,
	reminderHumanText,
	reschedulePatch,
	VIEW_TIME_ZONE,
	type TaskRow,
	type ViewTask,
} from "../src/core/waffle/view-model.ts";
import type { Label, Project, Reminder, Task } from "../src/core/waffle/types.ts";

/** Sun 1 Nov 2026, 12:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T04:00:00.000Z");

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

const project = (over: Partial<Project> = {}): Project => ({
	id: "p-1",
	parentId: null,
	kind: "project",
	name: "Math 201",
	color: "#3e63dd",
	sort: null,
	archivedAt: null,
	createdAt: "2026-11-01T00:00:00.000Z",
	...over,
});

const label = (over: Partial<Label> = {}): Label => ({ id: "l-1", name: "campus", color: null, ...over });

const ids = (rows: readonly TaskRow[]): string[] => rows.map((row) => row.task.id);

describe("Today — NOW", () => {
	it("is overdue + due today, sorted by (priority, due time)", () => {
		const tasks = [
			task({ id: "p3", priority: 3, dueAt: "2026-11-01T01:00:00.000Z" }),
			task({ id: "p2-today", priority: 2, dueAt: "2026-11-01T09:00:00.000Z" }),
			task({ id: "p1", priority: 1, dueAt: "2026-11-01T09:00:00.000Z" }),
			task({ id: "p2-overdue", priority: 2, dueAt: "2026-10-31T09:00:00.000Z" }),
			task({ id: "p2-early", priority: 2, dueAt: "2026-11-01T00:30:00.000Z" }),
		];
		const model = buildToday(tasks, { now: NOW });
		assert.deepEqual(ids(model.now), ["p1", "p2-overdue", "p2-early", "p2-today", "p3"]);
	});

	it("caps the visible rows at 7 and hands the rest back for 'show all'", () => {
		const tasks = Array.from({ length: 9 }, (_, index) =>
			task({ id: `t${index}`, dueAt: `2026-11-01T0${index}:00:00.000Z` }),
		);
		const model = buildToday(tasks, { now: NOW });
		assert.equal(model.now.length, 7);
		assert.equal(model.nowMore.length, 2);
		assert.deepEqual(ids(model.nowMore), ["t7", "t8"]);
	});

	it("never scolds: a completed, an archived, an undated and a subtask row are all out", () => {
		const tasks = [
			task({ id: "done", completedAt: "2026-11-01T03:00:00.000Z" }),
			task({ id: "archived", archivedAt: "2026-11-01T03:00:00.000Z" }),
			task({ id: "undated", dueAt: null, dueHasTime: false }),
			task({ id: "subtask", parentId: "task-0" }),
			task({ id: "live" }),
		];
		const model = buildToday(tasks, { now: NOW });
		assert.deepEqual(ids(model.now), ["live"]);
	});

	it("labels a timed row whose instant has passed as Overdue, but not an all-day row due today", () => {
		const model = buildToday(
			[
				task({ id: "passed", dueAt: "2026-11-01T01:00:00.000Z" }),
				task({ id: "allday", dueAt: "2026-11-01T00:00:00.000Z", dueHasTime: false }),
				task({ id: "later", dueAt: "2026-11-01T09:00:00.000Z" }),
			],
			{ now: NOW },
		);
		const rows = new Map(model.now.map((row) => [row.task.id, row]));
		assert.equal(rows.get("passed")?.dayLabel, "Overdue");
		assert.equal(rows.get("passed")?.timeLabel, "09:00");
		assert.equal(rows.get("allday")?.dayLabel, "Today");
		assert.equal(rows.get("allday")?.timeLabel, null);
		assert.equal(rows.get("later")?.dayLabel, "Today");
		assert.equal(rows.get("later")?.timeLabel, "17:00");
	});

	it("resolves the project and the labels the row renders", () => {
		const tasks = [task({ id: "linked", projectId: "p-1", labelIds: ["l-1", "l-2"] })];
		const model = buildToday(tasks, {
			now: NOW,
			projects: [project()],
			labels: [label(), label({ id: "l-2", name: "errand" })],
		});
		assert.equal(model.now[0]?.project?.name, "Math 201");
		assert.deepEqual(
			model.now[0]?.labels.map((row) => row.name),
			["campus", "errand"],
		);
	});
});

describe("Today — NEXT", () => {
	it("groups the next seven local days by day, day order first", () => {
		const tasks = [
			task({ id: "fri", dueAt: "2026-11-07T09:00:00.000Z" }),
			task({ id: "tomorrow", dueAt: "2026-11-02T09:00:00.000Z" }),
			task({ id: "wed", dueAt: "2026-11-04T09:00:00.000Z" }),
		];
		const model = buildToday(tasks, { now: NOW });
		assert.deepEqual(
			model.next.map((day) => [day.key, day.label]),
			[
				["2026-11-02", "Tomorrow"],
				["2026-11-04", "Wed 4 Nov"],
				["2026-11-07", "Sat 7 Nov"],
			],
		);
		assert.deepEqual(ids(model.next[0]?.tasks ?? []), ["tomorrow"]);
	});

	it("sorts inside a day by (priority, due time)", () => {
		const model = buildToday(
			[
				task({ id: "late", priority: 4, dueAt: "2026-11-02T12:00:00.000Z" }),
				task({ id: "big", priority: 1, dueAt: "2026-11-02T12:00:00.000Z" }),
				task({ id: "early", priority: 4, dueAt: "2026-11-02T01:00:00.000Z" }),
			],
			{ now: NOW },
		);
		assert.deepEqual(ids(model.next[0]?.tasks ?? []), ["big", "early", "late"]);
	});

	it("stops at the seventh day ahead — today+8 is not 'this week'", () => {
		const model = buildToday(
			[
				task({ id: "edge", dueAt: "2026-11-08T09:00:00.000Z" }),
				task({ id: "beyond", dueAt: "2026-11-09T09:00:00.000Z" }),
			],
			{ now: NOW },
		);
		assert.deepEqual(
			model.next.flatMap((day) => ids(day.tasks)),
			["edge"],
		);
	});

	it("drops completed and archived NEXT rows too", () => {
		const model = buildToday(
			[
				task({ id: "done", dueAt: "2026-11-02T09:00:00.000Z", completedAt: "2026-11-01T03:00:00.000Z" }),
				task({ id: "archived", dueAt: "2026-11-02T09:00:00.000Z", archivedAt: "2026-11-01T03:00:00.000Z" }),
			],
			{ now: NOW },
		);
		assert.deepEqual(model.next, []);
	});
});

describe("the human day labels", () => {
	it("Today / Tomorrow / the weekday and date", () => {
		assert.equal(humanDayLabel("2026-11-01", "2026-11-01"), "Today");
		assert.equal(humanDayLabel("2026-11-02", "2026-11-01"), "Tomorrow");
		assert.equal(humanDayLabel("2026-11-07", "2026-11-01"), "Sat 7 Nov");
		assert.equal(humanDayLabel("2026-12-24", "2026-11-01"), "Thu 24 Dec");
	});

	it("localDayKey reads the design's one zone, not the host's", () => {
		// 2026-11-01T17:30Z is already Mon 2 Nov in Kuala Lumpur (UTC+8).
		assert.equal(localDayKey("2026-11-01T17:30:00.000Z"), "2026-11-02");
		assert.equal(localDayKey(NOW), "2026-11-01");
		assert.equal(localDayKey("2026-11-07"), "2026-11-07");
	});

	it("isOverdue compares the clock for a timed task and the day for an all-day one", () => {
		assert.equal(isOverdue(task({ dueAt: "2026-11-01T01:00:00.000Z" }), NOW), true);
		assert.equal(isOverdue(task({ dueAt: "2026-11-01T09:00:00.000Z" }), NOW), false);
		assert.equal(
			isOverdue(task({ dueAt: "2026-11-01T00:00:00.000Z", dueHasTime: false }), NOW),
			false,
		);
		assert.equal(
			isOverdue(task({ dueAt: "2026-10-31T00:00:00.000Z", dueHasTime: false }), NOW),
			true,
		);
	});
});

describe("reminder human text (design §8.4)", () => {
	it("relative reminders read as the offset before the due time", () => {
		assert.equal(reminderHumanText(reminder({ offsetMin: 30 })), "30 min before");
		assert.equal(reminderHumanText(reminder({ offsetMin: 0 })), "at the due time");
		assert.equal(reminderHumanText(reminder({ offsetMin: 60 })), "1 h before");
		assert.equal(reminderHumanText(reminder({ offsetMin: 90 })), "1 h 30 min before");
		assert.equal(reminderHumanText(reminder({ offsetMin: 1 })), "1 min before");
	});

	it("an absolute reminder on the same local day reads 'at 17:00'", () => {
		assert.equal(
			reminderHumanText(reminder({ kind: "absolute", offsetMin: null, triggerAt: "2026-11-01T09:00:00.000Z" }), {
				now: NOW,
			}),
			"at 17:00",
		);
		assert.equal(
			reminderHumanText(reminder({ kind: "absolute", offsetMin: null, triggerAt: "2026-11-07T09:00:00.000Z" }), {
				now: NOW,
			}),
			"on Sat 7 Nov, 17:00",
		);
	});

	it("recurring and location reminders never render a raw rule", () => {
		assert.equal(
			reminderHumanText(
				reminder({ kind: "recurring", offsetMin: null, rrule: "FREQ=DAILY;INTERVAL=1" }),
			),
			"every day",
		);
		assert.equal(
			reminderHumanText(
				reminder({ kind: "recurring", offsetMin: null, rrule: "FREQ=WEEKLY;INTERVAL=2" }),
			),
			"every 2 weeks",
		);
		assert.equal(
			reminderHumanText(
				reminder({ kind: "location", offsetMin: null, placeLabel: "Campus" }),
			),
			"at Campus",
		);
	});
});

describe("the reschedule choices (an overdue row's affordance)", () => {
	const overdue = task({ dueAt: "2026-10-31T09:00:00.000Z" });

	it("tomorrow keeps the clock time for a timed task", () => {
		assert.deepEqual(reschedulePatch(overdue, "tomorrow", NOW), {
			dueAt: "2026-11-02T09:00:00.000Z",
			dueHasTime: true,
			dueTimezone: VIEW_TIME_ZONE,
		});
	});

	it("tomorrow moves an all-day task to the next local midnight", () => {
		const allday = task({ dueAt: "2026-10-31T00:00:00.000Z", dueHasTime: false, dueTimezone: null });
		// Local midnight on 2 Nov in Kuala Lumpur is 16:00 UTC on 1 Nov.
		assert.deepEqual(reschedulePatch(allday, "tomorrow", NOW), {
			dueAt: "2026-11-01T16:00:00.000Z",
			dueHasTime: false,
			dueTimezone: null,
		});
	});

	it("next evening is 19:00 local, tonight when it is still ahead", () => {
		assert.deepEqual(reschedulePatch(overdue, "evening", NOW), {
			dueAt: "2026-11-01T11:00:00.000Z",
			dueHasTime: true,
			dueTimezone: VIEW_TIME_ZONE,
		});
		// 20:00 local — tonight has passed, so tomorrow evening.
		assert.equal(
			reschedulePatch(overdue, "evening", new Date("2026-11-01T12:00:00.000Z"))?.dueAt,
			"2026-11-02T11:00:00.000Z",
		);
	});

	it("pick a day keeps the clock time and rejects a malformed day", () => {
		assert.deepEqual(reschedulePatch(overdue, { day: "2026-11-07" }, NOW), {
			dueAt: "2026-11-07T09:00:00.000Z",
			dueHasTime: true,
			dueTimezone: VIEW_TIME_ZONE,
		});
		assert.equal(reschedulePatch(overdue, { day: "next friday" }, NOW), null);
	});
});

describe("the saved-view compiler (design §8.4)", () => {
	const tasks = [
		task({ id: "a", projectId: "p-1", labelIds: ["l-1"], priority: 1, dueAt: "2026-11-02T09:00:00.000Z", title: "Read chapter 4", notes: "for math" }),
		task({ id: "b", projectId: "p-1", labelIds: ["l-2"], priority: 3, dueAt: "2026-11-09T09:00:00.000Z", title: "Read chapter 5" }),
		task({ id: "c", projectId: null, labelIds: [], priority: 4, dueAt: null, dueHasTime: false, title: "Buy milk" }),
		task({ id: "d", projectId: "p-1", labelIds: ["l-1"], priority: 2, dueAt: "2026-11-01T03:00:00.000Z", completedAt: "2026-11-01T03:00:00.000Z", title: "Old" }),
	];
	const view = (config: Record<string, unknown>) => applyTaskView(tasks, compileTaskView(config)).map((row) => row.id);

	it("defaults to open tasks and everything else", () => {
		assert.deepEqual(view({}), ["a", "b", "c"]);
	});

	it("filters by project, labels, priority and text together", () => {
		assert.deepEqual(view({ projectId: "p-1" }), ["a", "b"]);
		assert.deepEqual(view({ labelIds: ["l-1"] }), ["a"]);
		assert.deepEqual(view({ priorities: [1, 2] }), ["a"]);
		assert.deepEqual(view({ q: "chapter 5" }), ["b"]);
		assert.deepEqual(view({ q: "math" }), ["a"], "notes are searchable too");
		assert.deepEqual(view({ projectId: "p-1", priorities: [1], labelIds: ["l-1"] }), ["a"]);
	});

	it("filters a due range and a completed view", () => {
		assert.deepEqual(view({ dueFrom: "2026-11-05T00:00:00.000Z", dueTo: "2026-11-10T00:00:00.000Z" }), ["b"]);
		assert.deepEqual(view({ completed: true }), ["d"]);
	});

	it("ignores junk instead of throwing — the store keeps config opaque", () => {
		const compiled = compileTaskView({
			projectId: 7,
			labelIds: "l-1",
			priorities: [9, 2, "x"],
			dueFrom: true,
			q: 42,
			completed: "yes",
		});
		assert.deepEqual(compiled, {
			projectId: undefined,
			labelIds: [],
			priorities: [2],
			dueFrom: null,
			dueTo: null,
			q: "",
			completed: false,
		});
	});
});
