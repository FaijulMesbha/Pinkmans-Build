/**
 * The Personal page's render pins (2026-11-05).
 *
 * SSR is the project's component-test convention: the view renders its
 * initial (collapsed) state against a fixed clock, so the status copy, the
 * section membership and the quiet affordances are pinned without a DOM.
 *
 * The clock is 12:00 on 15 March 2027 in Asia/Kuala_Lumpur (04:00Z) — a
 * fixed FUTURE date, so the test does not rot as the wall clock moves.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PersonalView } from "../components/waffle/personal-view.tsx";
import { buildPersonalSections } from "../src/core/waffle/personal.ts";
import type { PersonalItem } from "../src/core/waffle/types.ts";

/** 12:00 on Mon 15 Mar 2027 in Asia/Kuala_Lumpur. */
const NOW = new Date("2027-03-15T04:00:00.000Z");

function item(overrides: Partial<PersonalItem> = {}): PersonalItem {
	return {
		id: "item-1",
		name: "A thing",
		note: "",
		kind: "elapsed",
		intervalDays: null,
		remind: false,
		remindHour: 9,
		lastDoneAt: null,
		doneCount: 0,
		nextRemindAt: null,
		archivedAt: null,
		createdAt: "2027-01-01T00:00:00.000Z",
		updatedAt: "2027-01-01T00:00:00.000Z",
		...overrides,
	};
}

// 1 Mar + 7 days = 8 Mar, so 15 Mar is 7 days overdue.
const overdue = item({
	id: "overdue",
	name: "Water plants",
	kind: "periodic",
	intervalDays: 7,
	remind: true,
	lastDoneAt: "2027-03-01T00:00:00.000Z",
	doneCount: 2,
});
// 8 Mar + 7 days = 15 Mar — due today.
const dueToday = item({
	id: "due-today",
	name: "Change the sheets",
	kind: "periodic",
	intervalDays: 7,
	lastDoneAt: "2027-03-08T00:00:00.000Z",
	doneCount: 1,
});
// 13 Mar + 7 days = 20 Mar — 5 days away.
const upcoming = item({
	id: "upcoming",
	name: "Call home",
	kind: "periodic",
	intervalDays: 7,
	lastDoneAt: "2027-03-13T00:00:00.000Z",
	doneCount: 3,
});
const elapsedToday = item({
	id: "elapsed-today",
	name: "Journal",
	kind: "elapsed",
	lastDoneAt: "2027-03-15T00:00:00.000Z",
	doneCount: 4,
});
const elapsedYesterday = item({
	id: "elapsed-1",
	name: "Stretch",
	kind: "elapsed",
	lastDoneAt: "2027-03-14T00:00:00.000Z",
	doneCount: 1,
});
const neverElapsed = item({ id: "never-elapsed", name: "Never elapsed", kind: "elapsed" });
const neverPeriodic = item({
	id: "never-periodic",
	name: "Never periodic",
	kind: "periodic",
	intervalDays: 7,
	remind: true,
});

const sections = buildPersonalSections(
	[overdue, dueToday, upcoming, elapsedToday, elapsedYesterday, neverElapsed, neverPeriodic],
	NOW,
);

function render(over: Partial<React.ComponentProps<typeof PersonalView>> = {}): string {
	return renderToStaticMarkup(<PersonalView sections={sections} now={NOW} {...over} />);
}

function tagOf(html: string, testid: string): string {
	const i = html.indexOf(`data-testid="${testid}"`);
	assert.ok(i >= 0, `missing ${testid}`);
	return html.slice(html.lastIndexOf("<", i), html.indexOf(">", i) + 1);
}

function sectionOf(html: string, id: string): string {
	const start = html.indexOf(`data-testid="personal-section-${id}"`);
	assert.ok(start >= 0, `missing section ${id}`);
	const next = [
		...["due", "upcoming", "tracking"].map((candidate) =>
			html.indexOf(`data-testid="personal-section-${candidate}"`, start + 1),
		),
		html.indexOf('data-testid="personal-archived"', start + 1),
	]
		.filter((index) => index > start)
		.sort((a, b) => a - b)[0];
	return html.slice(start, next ?? html.length);
}

function itemIds(sectionHtml: string): string[] {
	return [...sectionHtml.matchAll(/data-item-id="([^"]+)"/gu)].map((match) => match[1]!);
}

describe("Personal's sections and order", () => {
	it("renders Due now, Upcoming, Tracking in that order", () => {
		const html = render();
		const positions = ["due", "upcoming", "tracking"].map((id) =>
			html.indexOf(`data-testid="personal-section-${id}"`),
		);
		assert.ok(positions.every((index) => index >= 0), "every section exists");
		assert.deepEqual([...positions].sort((a, b) => a - b), positions, "sections stay in order");
		assert.ok(html.includes(">Due now<"));
		assert.ok(html.includes(">Upcoming<"));
		assert.ok(html.includes(">Tracking<"));
	});

	it("puts each row in exactly one section, in the model's order", () => {
		const html = render();
		assert.deepEqual(itemIds(sectionOf(html, "due")), ["overdue", "due-today"]);
		assert.deepEqual(itemIds(sectionOf(html, "upcoming")), ["upcoming"]);
		assert.deepEqual(itemIds(sectionOf(html, "tracking")), [
			"elapsed-today",
			"elapsed-1",
			"never-elapsed",
			"never-periodic",
		]);
	});

	it("skips an empty section but keeps the page's empty state", () => {
		const noUpcoming = buildPersonalSections(
			[overdue, elapsedToday],
			NOW,
		);
		const html = renderToStaticMarkup(<PersonalView sections={noUpcoming} now={NOW} />);
		assert.ok(!html.includes('data-testid="personal-section-upcoming"'));
		assert.ok(html.includes('data-testid="personal-section-tracking"'));
	});
});

describe("Personal's copy", () => {
	it("renders the pinned headlines and details without re-deriving them", () => {
		const html = render();
		assert.ok(html.includes("7 days overdue"));
		assert.ok(html.includes("Due today"));
		assert.ok(html.includes("Due in 5 days"));
		assert.ok(html.includes("Last done 14 days ago · every week"));
		assert.ok(html.includes("Last done 2 days ago · every week"));
		assert.ok(html.includes("Done today"));
		assert.ok(html.includes("1 day ago"));
		assert.ok(html.includes("Not logged yet"));
		assert.ok(html.includes("Every week"), "a never-logged periodic item says its interval");
	});

	it("shows the due/tracked count in the header", () => {
		const html = render();
		assert.ok(html.includes("2 due · 7 tracked"));
		assert.ok(tagOf(html, "personal-count").includes("font-mono"));
	});
});

describe("Personal's archived disclosure", () => {
	it("keeps archived items out of the active groups and offers Unarchive", () => {
		const archivedItem = item({
			id: "archived-1",
			name: "Old plants",
			kind: "elapsed",
			lastDoneAt: "2027-02-01T00:00:00.000Z",
			archivedAt: "2027-03-01T00:00:00.000Z",
		});
		const html = render({ archivedItems: [archivedItem] });
		assert.ok(html.includes('data-testid="personal-archived"'), "the quiet disclosure exists");
		assert.ok(html.includes("Archived (1)"), "the summary carries the count");
		assert.ok(html.includes("Old plants"));
		assert.ok(html.includes(">Archived<"), "the archived row's muted status");
		assert.ok(
			html.includes('data-testid="personal-unarchive-archived-1"'),
			"one Unarchive action per archived row",
		);

		const activeHtml = ["due", "upcoming", "tracking"]
			.map((id) => sectionOf(html, id))
			.join("");
		assert.ok(
			!activeHtml.includes('data-item-id="archived-1"'),
			"an archived item never joins the active sections",
		);
		assert.ok(html.includes("2 due · 7 tracked"), "the header count stays active-only");

		assert.ok(
			!render().includes('data-testid="personal-archived"'),
			"no disclosure when nothing is archived",
		);
	});

	it("an archived-only tracker says no active items instead of claiming it is empty", () => {
		const archivedItem = item({
			id: "archived-1",
			name: "Old plants",
			kind: "elapsed",
			lastDoneAt: "2027-02-01T00:00:00.000Z",
			archivedAt: "2027-03-01T00:00:00.000Z",
		});
		const html = renderToStaticMarkup(
			<PersonalView
				sections={{ due: [], upcoming: [], tracking: [], dueCount: 0 }}
				now={NOW}
				archivedItems={[archivedItem]}
			/>,
		);
		assert.ok(html.includes('data-testid="personal-archived"'), "the disclosure still shows");
		assert.ok(html.includes("Archived (1)"));
		assert.ok(html.includes("No active items — see Archived below."));
		assert.ok(!html.includes("Nothing tracked yet."), "not the genuinely-empty state");
		assert.ok(!html.includes('data-testid="personal-empty"'));
	});
});

describe("Personal's quiet affordances", () => {
	it("gives each row a check button with the item's name", () => {
		const html = render();
		const check = tagOf(html, "personal-check");
		assert.ok(check.includes('aria-label="Mark Water plants done"'), check);
		assert.ok(check.includes("pointer-coarse:size-11"), "a 44 px touch target");
		assert.ok(!check.includes("text-lh-gold"), "the check is not a gold action");
	});

	it("offers the add card from the header and from the empty state", () => {
		const html = render();
		assert.ok(html.includes('data-testid="personal-add"'));
		assert.ok(html.includes("+ Add something"));

		const empty = renderToStaticMarkup(
			<PersonalView
				sections={{ due: [], upcoming: [], tracking: [], dueCount: 0 }}
				now={NOW}
			/>,
		);
		assert.ok(empty.includes('data-testid="personal-section-tracking"') === false);
		assert.ok(empty.includes("Nothing tracked yet."));
		assert.ok(empty.includes('data-testid="personal-add-empty"'));
		assert.ok(empty.includes("+ Add something"));
	});

	it("disables a row's check while its request is in flight", () => {
		const html = render({ savingIds: ["overdue"] });
		const check = tagOf(html, "personal-check");
		assert.ok(check.includes("disabled"), check);
	});
});

describe("Personal's error seams", () => {
	it("renders an empty list and a broken timestamp without crashing", () => {
		const empty = renderToStaticMarkup(
			<PersonalView sections={buildPersonalSections([], NOW)} now={NOW} />,
		);
		assert.ok(empty.includes("Nothing tracked yet."));

		const brokenSections = buildPersonalSections(
			[
				item({
					id: "broken",
					name: "Broken timestamp",
					kind: "periodic",
					intervalDays: 7,
					lastDoneAt: "not-an-instant",
				}),
			],
			NOW,
		);
		const broken = renderToStaticMarkup(<PersonalView sections={brokenSections} now={NOW} />);
		assert.ok(broken.includes("Broken timestamp"));
		assert.ok(broken.includes("Not logged yet"));
	});

	it("renders an inline muted error line, never a crash", () => {
		const html = render({ error: "Could not load your personal items yet." });
		assert.ok(html.includes('data-testid="personal-error"'));
		assert.ok(html.includes("Could not load your personal items yet."));
	});
});
