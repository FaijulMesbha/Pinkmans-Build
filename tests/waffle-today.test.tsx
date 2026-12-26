/**
 * Segment 10 · task 10.1 — Today's render pins (design §8.3).
 *
 * SSR is the project's component-test convention: effects don't run, so the
 * view renders its initial state against the pure model. The acceptance
 * fixture is the brief's own: 3 overdue + 5 due today + 10 this week, calm
 * at 390 px and 1280 px (the width-invariant markup is pinned here; the
 * class contract is the responsive seam).
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TodayView, todayMarker } from "../components/waffle/today-view.tsx";
import { buildToday, VIEW_TIME_ZONE, type ViewTask } from "../src/core/waffle/view-model.ts";
import type { Entry, Project, Task } from "../src/core/waffle/types.ts";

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

const entry = (over: Partial<Entry> = {}): Entry => ({
	id: "entry-1",
	kind: "note",
	title: "A captured thought",
	body: "",
	why: null,
	collectionId: null,
	source: "web",
	createdAt: "2026-11-01T02:00:00.000Z",
	updatedAt: "2026-11-01T02:00:00.000Z",
	archivedAt: null,
	pinned: false,
	meta: {},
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

/** The acceptance day: 3 overdue + 5 today + 10 across this week. */
const DAY: ViewTask[] = [
	task({ id: "overdue-1", title: "Email the tutor", priority: 2, dueAt: "2026-10-30T09:00:00.000Z" }),
	task({ id: "overdue-2", title: "Return the library book", priority: 3, dueAt: "2026-10-31T02:00:00.000Z", projectId: "p-1", labelIds: ["l-1"] }),
	task({ id: "overdue-3", title: "Pay the hostel fee", priority: 4, dueAt: "2026-10-29T00:00:00.000Z", dueHasTime: false, dueTimezone: null }),
	...Array.from({ length: 5 }, (_, index) =>
		task({
			id: `today-${index}`,
			title: `Today item ${index + 1}`,
			priority: ((index % 4) + 1) as 1 | 2 | 3 | 4,
			// 14:00–18:00 in Kuala Lumpur — still ahead of the 12:00 clock, so
			// these are due today, not overdue.
			dueAt: `2026-11-01T${String(index + 6).padStart(2, "0")}:00:00.000Z`,
		}),
	),
	...Array.from({ length: 10 }, (_, index) =>
		task({
			id: `week-${index}`,
			title: `This week ${index + 1}`,
			priority: ((index % 4) + 1) as 1 | 2 | 3 | 4,
			dueAt: `2026-11-0${(index % 7) + 2}T09:00:00.000Z`,
			orderKey: `w${index}`,
		}),
	),
];

const model = buildToday(DAY, {
	now: NOW,
	projects: [project],
	labels: [{ id: "l-1", name: "campus", color: null }],
});
const captured = [entry({ id: "e1", title: "Idea one" }), entry({ id: "e2", title: "Idea two" }), entry({ id: "e3", title: "Idea three" })];

function render(over: Partial<React.ComponentProps<typeof TodayView>> = {}): string {
	return renderToStaticMarkup(
		<TodayView model={model} captured={captured} now={NOW} {...over} />,
	);
}

function tagOf(html: string, attribute: string, occurrence = 0): string {
	const needle = attribute.startsWith("data-") ? attribute : `data-testid="${attribute}"`;
	let from = 0;
	let index = -1;
	for (let found = 0; found <= occurrence; found += 1) {
		index = html.indexOf(needle, from);
		assert.ok(index >= 0, `missing ${needle} #${occurrence}`);
		from = index + 1;
	}
	return html.slice(html.lastIndexOf("<", index), html.indexOf(">", index) + 1);
}

function count(html: string, needle: string): number {
	return html.split(needle).length - 1;
}

describe("Today's order and headings (design §8.3)", () => {
	it("renders NOW, NEXT, CAPTURED, RESURFACED in that order", () => {
		const html = render();
		const order = ["today-now", "today-next", "today-captured", "today-resurfaced"].map((id) =>
			html.indexOf(`data-testid="${id}"`),
		);
		assert.ok(order.every((index) => index >= 0), "every section exists");
		assert.deepEqual([...order].sort((a, b) => a - b), order, "sections stay in design order");
		assert.ok(html.includes(">Now<") && html.includes(">Next<") && html.includes(">Captured<") && html.includes(">Resurfaced<"));
	});

	it("marks today with the one gold date, nowhere else", () => {
		assert.equal(todayMarker(NOW), "Sun 1 Nov");
		const html = render();
		assert.ok(html.includes("Sun 1 Nov"));
		const marker = tagOf(html, "today-marker");
		assert.ok(marker.includes("text-lh-gold"));
		// Gold never colours body text: the task titles are not gold.
		assert.ok(!/class="[^"]*text-lh-gold[^"]*"[^>]*>[\s\S]{0,80}A task/.test(html));
	});
});

describe("the acceptance day — 3 overdue + 5 today + 10 this week", () => {
	it("shows seven NOW rows and offers the rest without a count of shame", () => {
		const html = render();
		assert.equal(model.now.length, 7);
		assert.equal(model.nowMore.length, 1);
		// 7 visible NOW + 10 NEXT rows.
		assert.equal(count(html, 'data-testid="task-row"'), 17);
		assert.ok(html.includes("Show all (8)"));
		assert.ok(!/You have|you have|streak|overdue tasks|days? overdue/i.test(html), "no scolding copy");
	});

	it("reveals the eighth NOW row when show-all starts expanded", () => {
		const html = render({ initialShowAll: true });
		assert.equal(count(html, 'data-testid="task-row"'), 18);
		assert.ok(!html.includes("Show all ("));
	});

	it("gives each overdue row the reschedule affordance — not a red count", () => {
		const html = render({ onReschedule: () => {} });
		assert.equal(count(html, 'data-overdue="true"'), 3);
		assert.equal(count(html, 'data-testid="task-reschedule"'), 3);
		assert.ok(count(html, 'data-testid="task-reschedule-tomorrow"') === 3);
		assert.ok(count(html, 'data-testid="task-reschedule-evening"') === 3);
		assert.ok(count(html, 'data-testid="task-reschedule-day"') === 3);
		assert.ok(!html.includes("text-red"), "no red overdue styling anywhere");
	});

	it("stamps an overdue row honestly ('Overdue · 17:00') and its priority dot", () => {
		const html = render();
		const first = tagOf(html, 'data-task-id="overdue-1"');
		assert.ok(first.includes('data-overdue="true"'));
		assert.equal(
			(html.match(/Overdue · 17:00/g) ?? []).length,
			1,
			"one timed overdue 17:00 row in the fixture",
		);
		assert.ok(html.includes('aria-label="P2"') && html.includes("bg-p2"));
		// The project's colour is the 3 px rail, inline (never a token).
		assert.ok(html.includes("border-left-color:#3e63dd"));
	});
});

describe("CAPTURED and RESURFACED", () => {
	it("fades exactly the last three captures, one line each", () => {
		const html = render();
		const capturedSection = html.slice(
			html.indexOf('data-testid="today-captured"'),
			html.indexOf('data-testid="today-resurfaced"'),
		);
		assert.equal(count(capturedSection, 'data-testid="today-captured-row"'), 3);
		assert.equal((capturedSection.match(/opacity-60/g) ?? []).length, 3);
		assert.ok(capturedSection.includes("Idea one") && capturedSection.includes("Idea three"));
	});

	it("renders the RESURFACED slot, empty until segment 16 fills it", () => {
		const html = render();
		assert.ok(html.includes('data-testid="today-resurfaced"'));
		assert.ok(html.includes("Nothing resurfaced."));
		const filled = render({ resurfaced: <p data-testid="insight-card">This week</p> });
		assert.ok(filled.includes("This week"));
	});
});

describe("the responsive seam (390 px and 1280 px)", () => {
	it("uses the calm page width and the mobile-first 4 px rhythm", () => {
		const html = render();
		const root = tagOf(html, "today");
		assert.ok(root.includes("max-w-3xl"), "caps the measure on a wide screen");
		assert.ok(root.includes("w-full"), "fills a 390 px viewport");
		assert.ok(root.includes("px-4") && root.includes("sm:px-6"), "4 px rhythm, wider padding from sm");
		// Every row is a multiple of the 4 px rhythm (min-h-9 = 36 px).
		assert.ok(tagOf(html, "task-row", 0).includes("min-h-9"));
	});

	it("no horizontal overflow primitives: truncating titles, wrapping chips", () => {
		const html = render();
		assert.ok(html.includes("truncate"));
		assert.ok(html.includes("flex-wrap"));
	});
});
