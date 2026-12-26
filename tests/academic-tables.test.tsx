/**
 * Segment 14 · task 14.2 — the assessments table, the timetable and the
 * grade card (design §8.6, §12.3; plan 14.2).
 *
 * Three layers are pinned here:
 *  - the pure maths: `neededOnRemaining` (core, added under the wave
 *    deviation: segment 13's grade.ts exposed only `computeGrade`), the
 *    table's due sort, the score parser, and the timetable's minute →
 *    (column, top%, height%) geometry;
 *  - the SSR pins: the table's weight/score/status cells + the two
 *    responsive layouts, the grade card's four facts, and the 7 × 12 grid
 *    with today's gold dot;
 *  - the acceptance path, mounted in linkedom: completing the linked task
 *    posts once and the table flips on the refetch, and a `waffle-changed`
 *    frame refetches the table without a reload.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { act, createElement } from "react";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";
import type { Root } from "react-dom/client";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { CourseSurface } from "../components/waffle/academic/course-page.tsx";
import {
	AssessmentsTable,
	assessmentDueLabel,
	scorePatch,
	sortAssessments,
} from "../components/waffle/academic/assessments-table.tsx";
import {
	DEFAULT_GRADE_TARGET_PCT,
	GradeCard,
	formatPct,
	neededLine,
} from "../components/waffle/academic/grade-card.tsx";
import {
	TIMETABLE_DAY_LABELS,
	TIMETABLE_HOURS,
	Timetable,
	minutePercent,
	timetablePlacement,
	todayWeekday,
} from "../components/waffle/academic/timetable.tsx";
import { computeGrade, neededOnRemaining, type GradeRow } from "../src/core/waffle/grade.ts";
import type {
	Assessment,
	ClassBlock,
	Course,
	Term,
} from "../src/core/waffle/types.ts";
import type { ViewTask } from "../src/core/waffle/view-model.ts";

/** Sun 1 Nov 2026, 12:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T04:00:00.000Z");

const term = (over: Partial<Term> = {}): Term => ({
	id: "t-1",
	name: "Semester 2",
	startDate: "2026-10-01",
	endDate: "2027-02-01",
	kind: "semester",
	...over,
});

const course = (over: Partial<Course> = {}): Course => ({
	id: "c-1",
	termId: "t-1",
	code: "MATH 201",
	title: "Linear Algebra",
	instructor: "Dr. Lim",
	credits: 3,
	color: "#3e63dd",
	notes: null,
	archivedAt: null,
	createdAt: "2026-10-01T00:00:00.000Z",
	...over,
});

const assessment = (over: Partial<Assessment> = {}): Assessment => ({
	id: "a-1",
	courseId: "c-1",
	title: "Problem set 1",
	kind: "assignment",
	dueAt: "2026-11-06T10:00:00.000Z",
	deadlineAt: null,
	weightPct: 20,
	maxScore: 100,
	score: null,
	status: "open",
	taskId: "task-1",
	notes: null,
	createdAt: "2026-10-01T00:00:00.000Z",
	updatedAt: "2026-10-01T00:00:00.000Z",
	...over,
});

const block = (over: Partial<ClassBlock> = {}): ClassBlock => ({
	id: "b-1",
	courseId: "c-1",
	weekday: 1,
	startMin: 540,
	endMin: 630,
	room: "LT2",
	kind: "lecture",
	validFrom: null,
	validTo: null,
	gcalEventId: null,
	...over,
});

/** 20% at 80/100, 30% at 45/50, 50% ungraded → earned 86, graded 50. */
const GRADE_ROWS: GradeRow[] = [
	{ weightPct: 20, maxScore: 100, score: 80 },
	{ weightPct: 30, maxScore: 50, score: 45 },
	{ weightPct: 50, maxScore: 100, score: null },
];

describe("the grade arithmetic (design §8.6: a calculation, never a judgment)", () => {
	it("neededOnRemaining solves for the target on the remaining weight", () => {
		assert.equal(neededOnRemaining(GRADE_ROWS, 80), 74);
		assert.equal(neededOnRemaining(GRADE_ROWS, 86), 86);
		assert.equal(neededOnRemaining(GRADE_ROWS, 100), 114, "unclamped: out of reach is still a number");
	});

	it("with nothing graded yet the target IS the need", () => {
		const rows: GradeRow[] = [
			{ weightPct: 40, maxScore: 100, score: null },
			{ weightPct: 60, maxScore: 100, score: null },
		];
		assert.equal(neededOnRemaining(rows, 90), 90);
	});

	it("returns null when no weighted work remains", () => {
		const done: GradeRow[] = [{ weightPct: 100, maxScore: 100, score: 82 }];
		assert.equal(neededOnRemaining(done, 90), null);
		assert.equal(neededOnRemaining([], 90), null, "no weights at all");
		assert.equal(neededOnRemaining(GRADE_ROWS, Number.NaN), null);
	});
});

describe("the grade card renders the core's numbers", () => {
	it("shows current %, graded weight, remaining weight and what is needed", () => {
		const html = renderToStaticMarkup(
			<GradeCard
				grade={computeGrade(GRADE_ROWS)}
				targetPct={DEFAULT_GRADE_TARGET_PCT}
				neededPct={neededOnRemaining(GRADE_ROWS, DEFAULT_GRADE_TARGET_PCT)}
			/>,
		);
		assert.ok(html.includes('data-testid="grade-card"'));
		assert.ok(html.includes("86%"));
		assert.ok(html.includes("(B)"), "the letter band is computeGrade's");
		assert.ok(html.includes("Graded 50%"));
		assert.ok(html.includes("Remaining 50%"));
		assert.ok(html.includes("You need 74% on the remaining 50% for 80%."));
		assert.ok(html.includes("width:86%"), "the thin bar is the current percentage");
		assert.ok(!html.includes("<svg"), "no chart library, no chart");
	});

	it("says the honest settled variant when every weight is graded", () => {
		const grade = computeGrade([{ weightPct: 100, maxScore: 100, score: 82 }]);
		const html = renderToStaticMarkup(<GradeCard grade={grade} neededPct={null} />);
		assert.ok(html.includes("All of the weight is graded."));
		assert.ok(html.includes("82%"));
	});

	it("formats percentages without invented precision, and the target is explicit", () => {
		assert.equal(formatPct(86), "86");
		assert.equal(formatPct(86.025), "86.03");
		assert.equal(formatPct(12.5), "12.5");
		const grade = computeGrade(GRADE_ROWS);
		assert.equal(neededLine(grade, 80, 74), "You need 74% on the remaining 50% for 80%.");
		assert.equal(neededLine(grade, 80, 120).includes("would reach 80%"), true);
	});
});

describe("the assessments table (design §8.6)", () => {
	const rows = [
		assessment({ id: "later", title: "Final exam", dueAt: "2026-12-10T10:00:00.000Z", weightPct: 40 }),
		assessment({ id: "early", title: "Problem set 1", dueAt: "2026-11-03T10:00:00.000Z", score: 85 }),
		assessment({ id: "undated", title: "Participation", dueAt: null, weightPct: null, taskId: null }),
	];

	it("sorts by due date, undated last, deterministically", () => {
		assert.deepEqual(
			sortAssessments(rows).map((row) => row.id),
			["early", "later", "undated"],
		);
		assert.equal(assessmentDueLabel(rows[1] as Assessment, NOW), "Tue 3 Nov");
		assert.equal(assessmentDueLabel(rows[2] as Assessment, NOW), "No date");
	});

	it("renders weight / score / status, and edits parse honestly", () => {
		const html = renderToStaticMarkup(<AssessmentsTable assessments={rows} now={NOW} />);
		assert.ok(html.includes('data-testid="assessments-table"'));
		assert.equal((html.match(/data-testid="assessment-row"/g) ?? []).length, 3, "desktop rows");
		assert.equal((html.match(/data-testid="assessment-row-mobile"/g) ?? []).length, 3, "stacked rows");
		const early = html.indexOf("Problem set 1");
		const later = html.indexOf("Final exam");
		const undated = html.indexOf("Participation");
		assert.ok(early < later && later < undated, "due order survives the markup");
		assert.ok(html.includes("20%") && html.includes("40%"));
		assert.ok(html.includes('value="85"'), "the score cell keeps the stored score");
		assert.ok(html.includes('data-testid="assessment-status-early"'));
		assert.ok(html.includes('data-status="open"'));
		// The linked task's completion checkbox exists only where there is a task.
		assert.ok(html.includes('data-testid="assessment-complete-early"'));
		assert.ok(!html.includes('data-testid="assessment-complete-undated"'));

		assert.deepEqual(scorePatch(""), { score: null });
		assert.deepEqual(scorePatch("7/10"), { score: 7 });
		assert.deepEqual(scorePatch(" 12.5 "), { score: 12.5 });
		assert.equal(scorePatch("abc"), null);
		assert.equal(scorePatch("-1"), null);
	});

	it("is a real table at 1280 px and stacked rows at 390 px", () => {
		const html = renderToStaticMarkup(<AssessmentsTable assessments={rows} now={NOW} />);
		assert.ok(html.includes("hidden w-full border-collapse text-left md:table"));
		assert.ok(html.includes("flex flex-col gap-2 md:hidden"));
	});
});

describe("the timetable (design §8.6)", () => {
	it("positions a block by minutes, not by snapped cells", () => {
		const monday9 = timetablePlacement(block({ weekday: 1, startMin: 540, endMin: 630 }));
		assert.equal(monday9.column, 1);
		assert.equal(monday9.topPct, 16.667);
		assert.equal(monday9.heightPct, 12.5);

		const wednesday = timetablePlacement(block({ weekday: 3, startMin: 570, endMin: 660 }));
		assert.equal(wednesday.column, 3);
		assert.equal(wednesday.topPct, 20.833);

		const clamped = timetablePlacement(block({ weekday: 8, startMin: 360, endMin: 1200 }));
		assert.equal(clamped.column, 1, "ISO weekdays wrap");
		assert.equal(clamped.topPct, 0);
		assert.equal(clamped.heightPct, 100);
		assert.equal(minutePercent(420), 0);
		assert.equal(minutePercent(1140), 100);
	});

	it("marks today's column once, with the one allowed gold dot", () => {
		assert.equal(todayWeekday(NOW, "Asia/Kuala_Lumpur"), 7, "Sun 1 Nov");
		const html = renderToStaticMarkup(
			<Timetable blocks={[block()]} courses={[course()]} now={NOW} />,
		);
		assert.equal((html.match(/data-testid="timetable-day-/g) ?? []).length, 7);
		assert.equal((html.match(/data-testid="timetable-column-/g) ?? []).length, 7);
		assert.equal(TIMETABLE_HOURS, 12);
		assert.equal(TIMETABLE_DAY_LABELS.length, 7);
		assert.ok(html.includes("07:00") && html.includes("18:00"));
		assert.equal((html.match(/data-testid="timetable-today"/g) ?? []).length, 1);
		assert.ok(html.includes("bg-lh-gold"), "today is the only gold marker");
	});

	it("blocks are read-only links to their course, positioned inline", () => {
		const html = renderToStaticMarkup(
			<Timetable blocks={[block()]} courses={[course()]} now={NOW} />,
		);
		assert.ok(html.includes('data-testid="timetable-block"'));
		assert.ok(html.includes('href="/academic/c-1"'));
		assert.ok(html.includes("top:16.667%"));
		assert.ok(html.includes("height:12.5%"));
		assert.ok(html.includes("#3e63dd"), "the course colour is the block's rail");
		assert.ok(!html.includes("<input"), "read-only: no editor in the grid");
		assert.ok(html.includes("overflow-x-auto"), "390 px scrolls horizontally");
		assert.ok(html.includes("min-w-[640px]"));
	});
});

// ---------------------------------------------------------------------------
// The acceptance path: a mounted surface, a fake fetch and a fake SSE source
// ---------------------------------------------------------------------------

describe("completing the linked task and the event refetch", () => {
	const dom = parseHTML("<html><body></body></html>");
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	let root: Root;
	let host: HTMLElement;
	let createRoot: typeof import("react-dom/client").createRoot;
	let status = "open";
	let calls: string[] = [];
	let source: { source: NotifySource; emit: (name: string) => void };

	const viewTask = (): ViewTask => ({
		id: "task-1",
		projectId: null,
		sectionId: null,
		parentId: null,
		entryId: null,
		title: "MATH 201 — Problem set 1",
		notes: "",
		dueAt: "2026-11-06T10:00:00.000Z",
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
		createdAt: "2026-10-01T00:00:00.000Z",
		updatedAt: "2026-10-01T00:00:00.000Z",
		archivedAt: null,
		meta: {},
		labelIds: [],
		reminders: [],
	});

	function fakeFetch(): typeof fetch {
		const impl = async (input: RequestInfo | URL, init: RequestInit = {}) => {
			const url = String(input);
			const method = init.method ?? "GET";
			calls.push(`${method} ${url}`);
			if (method === "POST" && url.endsWith("/tasks/task-1/complete")) {
				status = "submitted";
				return Response.json({ ok: true });
			}
			if (method === "GET" && url.endsWith("/tasks/task-1")) return Response.json(viewTask());
			if (url.endsWith("/courses/c-1")) return Response.json(course());
			if (url.endsWith("/terms")) return Response.json([term()]);
			if (url.includes("/grade/c-1")) {
				return Response.json({
					courseId: "c-1",
					grade: computeGrade([
						{ weightPct: 20, maxScore: 100, score: status === "submitted" ? 85 : null },
					]),
					assessments: [assessment({ score: status === "submitted" ? 85 : null, status })],
				});
			}
			if (url.includes("/readings") || url.includes("/lectures") || url.includes("/blocks")) {
				return Response.json([]);
			}
			return Response.json({ error: "not found" }, { status: 404 });
		};
		return impl as unknown as typeof fetch;
	}

	function fakeSource(): { source: NotifySource; emit: (name: string) => void } {
		const events = new Map<string, Set<(data: string) => void>>();
		let open: (() => void) | null = null;
		return {
			source: {
				close() {},
				onOpen(callback) {
					open = callback;
				},
				onEvent(name, callback) {
					const set = events.get(name) ?? new Set<(data: string) => void>();
					set.add(callback);
					events.set(name, set);
				},
			},
			emit(name) {
				void open;
				for (const callback of [...(events.get(name) ?? [])]) callback("{}");
			},
		};
	}

	async function flush(): Promise<void> {
		for (let tick = 0; tick < 10; tick += 1) {
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
		}
	}

	function rowStatus(): string | null {
		return (
			document
				.querySelector('[data-testid="assessment-row"]')
				?.getAttribute("data-status") ?? null
		);
	}

	before(async () => {
		for (const [key, value] of Object.entries({
			window: dom.window,
			document: dom.document,
			navigator: globals.navigator ?? { userAgent: "", platform: "" },
			HTMLElement: dom.window.HTMLElement,
			HTMLInputElement: dom.window.HTMLInputElement,
			IS_REACT_ACT_ENVIRONMENT: true,
		})) {
			previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		({ createRoot } = await import("react-dom/client"));
	});

	after(() => {
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	});

	beforeEach(async () => {
		status = "open";
		calls = [];
		source = fakeSource();
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () => {
			root.render(
				<ServerEventsProvider connect={() => source.source}>
					<CourseSurface courseId="c-1" fetchImpl={fakeFetch()} now={NOW} />
				</ServerEventsProvider>,
			);
		});
		await flush();
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		host.remove();
	});

	it("mounts the table with the linked-task completion control", () => {
		assert.equal(rowStatus(), "open");
		assert.ok(document.querySelector('[data-testid="assessment-complete-a-1"]'));
		assert.ok(
			calls.some((call) => call.endsWith("/grade/c-1")),
			"the grade payload feeds the table and the card",
		);
	});

	it("completing the linked task posts once and flips the status on refetch", async () => {
		const box = document.querySelector<HTMLInputElement>(
			'[data-testid="assessment-complete-a-1"]',
		);
		assert.ok(box);
		box.checked = true;
		await act(async () => {
			box.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
		});
		await flush();
		assert.equal(calls.filter((call) => call.includes("/tasks/task-1/complete")).length, 1);
		assert.equal(rowStatus(), "submitted");
		assert.ok(document.querySelector('[data-testid="course-page"]'), "no reload: same surface");
	});

	it("a waffle-changed frame refetches and flips the status without a reload", async () => {
		const before = calls.length;
		// The task was completed somewhere else (Today, the phone): the server
		// now reports submitted, and the surface must learn it from the event.
		status = "submitted";
		await act(async () => {
			source.emit("waffle-changed");
			await new Promise((resolve) => setTimeout(resolve, 300));
		});
		await flush();
		assert.ok(calls.length > before, "the event refetched");
		assert.equal(rowStatus(), "submitted");
	});

	it("a row click opens the linked task's drawer", async () => {
		const row = document.querySelector<HTMLElement>('[data-testid="assessment-row"]');
		assert.ok(row);
		await act(async () => {
			row.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
		});
		await flush();
		assert.ok(calls.some((call) => call.endsWith("/tasks/task-1")));
		assert.ok(document.querySelector('[data-testid="task-drawer"]'));
	});
});
