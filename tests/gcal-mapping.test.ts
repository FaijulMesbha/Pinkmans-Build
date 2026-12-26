/**
 * Segment 12 · task 12.2 — the pure event mapping.
 *
 * No network, no db: task/class-block/assessment in, Google event body out
 * (and the move back in). The brief's test list: timed, all-day, recurring
 * (ONE event with an RRULE, never N), a class block bounded by the term, an
 * assessment as an all-day ⚠ event, and the relative-reminder cap.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const {
	taskToEvent,
	classBlockToEvent,
	assessmentToEvent,
	eventToTaskDue,
	colorIdForHex,
	colorIdForPriority,
	waffleKind,
	waffleTaskId,
	GCAL_TIME_ZONE,
} = await import("../src/server/waffle/gcal/mapping.ts");
type Task = import("../src/core/waffle/types.ts").Task;
type Project = import("../src/core/waffle/types.ts").Project;
type Reminder = import("../src/core/waffle/types.ts").Reminder;
type ClassBlock = import("../src/core/waffle/types.ts").ClassBlock;
type Course = import("../src/core/waffle/types.ts").Course;
type Term = import("../src/core/waffle/types.ts").Term;
type Assessment = import("../src/core/waffle/types.ts").Assessment;

const PROJECT: Project = {
	id: "prj_1",
	parentId: null,
	kind: "project",
	name: "Thesis",
	color: "#51b749",
	sort: null,
	archivedAt: null,
	createdAt: "2026-10-01T00:00:00.000Z",
};

function task(overrides: Partial<Task> = {}): Task {
	return {
		id: "tsk_1",
		projectId: "prj_1",
		sectionId: null,
		parentId: null,
		entryId: null,
		title: "Draft the methods chapter",
		notes: "Include the sampling frame.",
		dueAt: "2026-11-05T09:00:00.000Z",
		dueHasTime: true,
		dueTimezone: "Asia/Kuala_Lumpur",
		deadlineAt: null,
		durationMin: 45,
		priority: 2,
		recurrenceRule: null,
		recurrenceMode: null,
		recurrenceDtstart: null,
		completedAt: null,
		completedCount: 0,
		uncompletable: false,
		orderKey: "a",
		createdAt: "2026-10-01T00:00:00.000Z",
		updatedAt: "2026-10-01T00:00:00.000Z",
		archivedAt: null,
		meta: {},
		...overrides,
	};
}

function reminder(overrides: Partial<Reminder> = {}): Reminder {
	return {
		id: "rem_1",
		taskId: "tsk_1",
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
		createdAt: "2026-10-01T00:00:00.000Z",
		updatedAt: "2026-10-01T00:00:00.000Z",
		...overrides,
	};
}

const COURSE: Course = {
	id: "crs_1",
	termId: "trm_1",
	code: "CS101",
	title: "Intro to Computer Science",
	instructor: null,
	credits: 3,
	color: "#dc2127",
	notes: null,
	archivedAt: null,
	createdAt: "2026-09-01T00:00:00.000Z",
};

const TERM: Term = {
	id: "trm_1",
	name: "Fall 2026",
	startDate: "2026-09-07",
	endDate: "2026-12-18",
	kind: "semester",
};

describe("taskToEvent", () => {
	it("maps a timed task: project prefix, colour, deep link, private properties", () => {
		const event = taskToEvent({ task: task(), project: PROJECT, reminders: [reminder()] });
		assert.equal(event.summary, "[Thesis] Draft the methods chapter");
		assert.equal(event.start.dateTime, "2026-11-05T09:00:00.000Z");
		assert.equal(event.start.timeZone, "Asia/Kuala_Lumpur");
		assert.equal(event.end.dateTime, "2026-11-05T09:45:00.000Z");
		assert.equal(event.colorId, colorIdForHex("#51b749"));
		assert.match(event.description, /Include the sampling frame\./);
		assert.match(event.description, /waffle:\/\/task\/tsk_1/);
		assert.match(event.description, /Priority P2/);
		assert.deepEqual(event.extendedProperties.private, {
			waffleTaskId: "tsk_1",
			waffleKind: "task",
		});
		assert.deepEqual(event.reminders, {
			useDefault: false,
			overrides: [{ method: "popup", minutes: 30 }],
		});
	});

	it("maps an all-day task to date fields with an exclusive end date", () => {
		const event = taskToEvent({
			task: task({ dueAt: "2026-11-05T16:00:00.000Z", dueHasTime: false, dueTimezone: null }),
			project: PROJECT,
		});
		assert.equal(event.start.date, "2026-11-06");
		assert.equal(event.start.dateTime, undefined);
		assert.equal(event.end.date, "2026-11-07");
	});

	it("uses [Inbox] when the task has no project", () => {
		const event = taskToEvent({ task: task({ projectId: null }) });
		assert.equal(event.summary, "[Inbox] Draft the methods chapter");
		assert.equal(event.colorId, colorIdForPriority(2));
	});

	it("maps a recurring task to ONE event carrying one RRULE", () => {
		const event = taskToEvent({
			task: task({ recurrenceRule: "FREQ=WEEKLY;BYDAY=MO,WE", recurrenceMode: "fixed" }),
			project: PROJECT,
		});
		assert.deepEqual(event.recurrence, ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE"]);
	});

	it("normalises a date-only UNTIL to UTC for a timed event", () => {
		const event = taskToEvent({
			task: task({ recurrenceRule: "FREQ=DAILY;UNTIL=20261231" }),
			project: PROJECT,
		});
		assert.deepEqual(event.recurrence, ["RRULE:FREQ=DAILY;UNTIL=20261231T235959Z"]);
	});

	it("caps relative reminders at five, drops absolute and disabled ones, never defaults", () => {
		const reminders = [
			reminder({ id: "r1", offsetMin: 10 }),
			reminder({ id: "r2", offsetMin: 20 }),
			reminder({ id: "r3", offsetMin: 30 }),
			reminder({ id: "r4", offsetMin: 60 }),
			reminder({ id: "r5", offsetMin: 120 }),
			reminder({ id: "r6", offsetMin: 1440 }),
			reminder({ id: "abs", kind: "absolute", offsetMin: null, triggerAt: "2026-11-05T08:00:00.000Z" }),
			reminder({ id: "off", offsetMin: 5, enabled: false }),
		];
		const event = taskToEvent({ task: task(), project: PROJECT, reminders });
		assert.equal(event.reminders.useDefault, false);
		assert.equal(event.reminders.overrides.length, 5);
		assert.deepEqual(
			event.reminders.overrides.map((override) => override.minutes),
			[1440, 120, 60, 30, 20],
		);
	});

	it("sends no overrides and no Google default when there is no relative reminder", () => {
		const event = taskToEvent({
			task: task(),
			project: PROJECT,
			reminders: [reminder({ kind: "absolute", offsetMin: null })],
		});
		assert.deepEqual(event.reminders, { useDefault: false, overrides: [] });
	});
});

describe("classBlockToEvent", () => {
	const block: ClassBlock = {
		id: "blk_1",
		courseId: "crs_1",
		weekday: 4,
		startMin: 10 * 60,
		endMin: 11 * 60 + 30,
		room: "LT-3",
		kind: "lecture",
		validFrom: null,
		validTo: null,
		gcalEventId: null,
	};

	it("maps a class block to one weekly event bounded by the term", () => {
		const event = classBlockToEvent({ block, course: COURSE, term: TERM });
		assert.equal(event.summary, "[CS101] Intro to Computer Science");
		assert.match(event.description, /LT-3/);
		assert.match(event.description, /waffle:\/\/block\/blk_1/);
		assert.deepEqual(event.recurrence, ["RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20261218T235959Z"]);
		// The term starts Mon 2026-09-07; the first Thursday is the 10th, 10:00 local.
		assert.equal(event.start.dateTime, "2026-09-10T02:00:00.000Z");
		assert.equal(event.end.dateTime, "2026-09-10T03:30:00.000Z");
		assert.equal(event.start.timeZone, GCAL_TIME_ZONE);
		assert.deepEqual(event.extendedProperties.private, {
			waffleTaskId: "blk_1",
			waffleKind: "class-block",
		});
		assert.equal(event.colorId, colorIdForHex("#dc2127"));
	});
});

describe("assessmentToEvent", () => {
	it("maps an assessment to an all-day ⚠ event", () => {
		const assessment: Assessment = {
			id: "asm_1",
			courseId: "crs_1",
			title: "Final Exam",
			kind: "exam",
			dueAt: "2026-12-10T09:00:00.000Z",
			deadlineAt: null,
			weightPct: 40,
			maxScore: 100,
			score: null,
			status: "open",
			taskId: "tsk_9",
			notes: "Closed book.",
			createdAt: "2026-09-01T00:00:00.000Z",
			updatedAt: "2026-09-01T00:00:00.000Z",
		};
		const event = assessmentToEvent({ assessment, course: COURSE });
		assert.equal(event.summary, "⚠ CS101 — Final Exam");
		assert.equal(event.start.date, "2026-12-10");
		assert.equal(event.end.date, "2026-12-11");
		assert.match(event.description, /Closed book\./);
		assert.match(event.description, /Weight 40%/);
		assert.match(event.description, /waffle:\/\/assessment\/asm_1/);
		assert.deepEqual(event.extendedProperties.private, {
			waffleTaskId: "tsk_9",
			waffleKind: "assessment",
		});
	});
});

describe("event → due", () => {
	it("reads a timed event back as a UTC instant with its zone", () => {
		const due = eventToTaskDue({
			id: "evt_1",
			status: "confirmed",
			start: { dateTime: "2026-11-05T17:00:00+08:00", timeZone: "Asia/Kuala_Lumpur" },
			end: { dateTime: "2026-11-05T17:30:00+08:00" },
		});
		assert.deepEqual(due, {
			dueAt: "2026-11-05T09:00:00.000Z",
			dueHasTime: true,
			dueTimezone: "Asia/Kuala_Lumpur",
		});
	});

	it("reads an all-day event as local midnight in the pinned zone", () => {
		const due = eventToTaskDue({
			id: "evt_2",
			status: "confirmed",
			start: { date: "2026-11-05" },
			end: { date: "2026-11-06" },
		});
		assert.deepEqual(due, {
			dueAt: "2026-11-04T16:00:00.000Z",
			dueHasTime: false,
			dueTimezone: null,
		});
	});

	it("gives no due for a cancelled or start-less event", () => {
		assert.equal(eventToTaskDue({ id: "evt_3", status: "cancelled", start: { date: "2026-11-05" } }), null);
		assert.equal(eventToTaskDue({ id: "evt_4", status: "confirmed" }), null);
	});

	it("identifies the owning waffle object from private properties", () => {
		assert.equal(
			waffleTaskId({ id: "e", extendedProperties: { private: { waffleTaskId: "tsk_1" } } }),
			"tsk_1",
		);
		assert.equal(waffleKind({ id: "e", extendedProperties: { private: { waffleKind: "task" } } }), "task");
		assert.equal(waffleTaskId({ id: "e" }), null);
		assert.equal(waffleKind({ id: "e" }), null);
	});
});

describe("colour map", () => {
	it("maps the known Google palette hexes exactly", () => {
		assert.equal(colorIdForHex("#51b749"), "10");
		assert.equal(colorIdForHex("#dc2127"), "11");
		assert.equal(colorIdForHex("#5484ed"), "9");
	});

	it("finds the nearest id for an arbitrary hex and a stable default", () => {
		assert.equal(colorIdForHex("#ffb878"), "6");
		assert.equal(colorIdForHex("#fefefe"), "8");
		assert.equal(colorIdForHex(null), "9");
		assert.equal(colorIdForHex("not-a-colour"), "9");
	});

	it("maps priority to a fixed colour when the project has none", () => {
		assert.deepEqual(
			[1, 2, 3, 4].map((priority) => colorIdForPriority(priority)),
			["11", "6", "5", "9"],
		);
	});
});
