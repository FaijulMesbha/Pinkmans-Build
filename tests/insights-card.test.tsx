/**
 * Segment 16 · task 16.3 — the two cards and the settings section, SSR-pinned.
 *
 * The plan's Step 1 list: the "This week" card collapses (native `<details>`),
 * shows the four numbers in mono, and is never red; an empty week renders
 * zeros and no course line. The RESURFACED rows render three entries and a
 * dismiss, and the dismiss survives a reload because the ids land in the
 * local log (exercised through the injectable storage seam — no DOM needed).
 * The Settings → Waffle section replaces 06's stub and starts in its quiet
 * loading state under SSR.
 *
 * SSR is the project's component-test convention: effects never run, so the
 * render IS the initial state.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Entry } from "../src/core/waffle/types.ts";
import {
	InsightsCard,
	RESURFACE_STORAGE_KEY,
	ResurfacedRows,
	readResurfaceLog,
	recordResurfaced,
	signedTrend,
	courseLine,
	weekSentence,
	type ResurfaceStorage,
	type WeekStatsView,
} from "../components/waffle/insights-card.tsx";
import { WaffleSection } from "../components/settings/waffle-section.tsx";
import { TodayView } from "../components/waffle/today-view.tsx";
import { recentResurfacedIds } from "../src/core/waffle/resurface.ts";

const NOW = new Date("2026-11-01T02:00:00.000Z");
const DAY = 86_400_000;

const stats = (over: Partial<WeekStatsView> = {}): WeekStatsView => ({
	completed: 6,
	captured: 9,
	added: 8,
	overdueTrend: -2,
	perCourse: [{ courseId: "math", code: "MATH201", open: 2 }],
	...over,
});

const entry = (over: Partial<Entry> = {}): Entry => ({
	id: "entry-1",
	kind: "solution",
	title: "Solved the integral by substitution",
	body: "",
	why: null,
	collectionId: null,
	source: "web",
	createdAt: "2026-08-04T02:00:00.000Z",
	updatedAt: "2026-08-04T02:00:00.000Z",
	archivedAt: null,
	pinned: false,
	meta: {},
	...over,
});

/** The full opening tag of the element carrying a testid (attribute order is
 *  not contractual in React output). */
function tagOf(html: string, testid: string, from = 0): string {
	const index = html.indexOf(`data-testid="${testid}"`, from);
	assert.ok(index >= 0, `missing ${testid}`);
	return html.slice(html.lastIndexOf("<", index), html.indexOf(">", index) + 1);
}

function valueOf(html: string, testid: string): string {
	const start = html.indexOf(`data-testid="${testid}-value"`);
	assert.ok(start >= 0, `missing ${testid}-value`);
	const open = html.indexOf(">", start);
	const close = html.indexOf("</dd>", open);
	return html.slice(open + 1, close);
}

const RED = /text-red-|bg-red-|border-red-|text-destructive|#e5484d/i;

class MemoryStorage implements ResurfaceStorage {
	private readonly map = new Map<string, string>();
	getItem(key: string): string | null {
		return this.map.get(key) ?? null;
	}
	setItem(key: string, value: string): void {
		this.map.set(key, value);
	}
}

describe("InsightsCard", () => {
	it("collapses (native details/summary) and shows the five fields as four numbers", () => {
		const html = renderToStaticMarkup(<InsightsCard stats={stats()} />);
		assert.ok(html.includes("<details"));
		assert.ok(html.includes("<summary"));
		assert.ok(/\bopen\b/.test(tagOf(html, "insights-card")), "open by default");
		assert.ok(html.includes("This week"));
		assert.equal(valueOf(html, "insights-completed"), "6");
		assert.equal(valueOf(html, "insights-captured"), "9");
		assert.equal(valueOf(html, "insights-added"), "8");
		assert.equal(valueOf(html, "insights-overdue"), "-2");
		for (const label of ["Finished", "Captured", "Added", "Overdue"]) {
			assert.ok(html.includes(label), label);
		}
	});

	it("can be handed collapsed, and is never red", () => {
		const closed = renderToStaticMarkup(<InsightsCard stats={stats()} defaultOpen={false} />);
		assert.ok(!/\bopen\b/.test(tagOf(closed, "insights-card")));
		for (const html of [closed, renderToStaticMarkup(<InsightsCard stats={stats()} />)]) {
			assert.ok(!RED.test(html), "no red/destructive utility or priority colour");
		}
	});

	it("reads the week in one quiet sentence and the per-course line", () => {
		const html = renderToStaticMarkup(<InsightsCard stats={stats()} />);
		assert.ok(html.includes("More came in than went out."));
		assert.ok(tagOf(html, "insights-courses").length > 0);
		assert.ok(html.includes("MATH201 2"));
	});

	it("an empty week is zeros, never nulls, and never a course line", () => {
		const html = renderToStaticMarkup(
			<InsightsCard stats={{ completed: 0, captured: 0, added: 0, overdueTrend: 0, perCourse: [] }} />,
		);
		for (const testid of ["insights-completed", "insights-captured", "insights-added", "insights-overdue"]) {
			assert.equal(valueOf(html, testid), "0", testid);
		}
		assert.ok(html.includes("A quiet week."));
		assert.ok(!html.includes('data-testid="insights-courses"'));
	});

	it("weekSentence interprets without judging", () => {
		assert.equal(weekSentence({ completed: 0, captured: 3, added: 0, overdueTrend: 0, perCourse: [] }), "A quiet week.");
		assert.equal(
			weekSentence({ completed: 4, captured: 0, added: 0, overdueTrend: 1, perCourse: [] }),
			"Everything finished was already on the list.",
		);
		assert.equal(
			weekSentence({ completed: 0, captured: 0, added: 5, overdueTrend: 0, perCourse: [] }),
			"Everything is still ahead.",
		);
		assert.equal(
			weekSentence({ completed: 7, captured: 0, added: 5, overdueTrend: 0, perCourse: [] }),
			"More finished than started.",
		);
		assert.equal(
			weekSentence({ completed: 5, captured: 0, added: 5, overdueTrend: 0, perCourse: [] }),
			"Started and finished in equal measure.",
		);
	});

	it("signedTrend and courseLine are the tiny formatters", () => {
		assert.equal(signedTrend(2), "+2");
		assert.equal(signedTrend(-1), "-1");
		assert.equal(signedTrend(0), "0");
		assert.equal(courseLine([]), null);
		assert.equal(
			courseLine([
				{ courseId: "a", code: "MATH201", open: 2 },
				{ courseId: "b", code: "PHYS101", open: 1 },
			]),
			"MATH201 2 · PHYS101 1",
		);
	});
});

describe("ResurfacedRows", () => {
	const rows = [
		entry({ id: "a", title: "Solved the integral by substitution" }),
		entry({ id: "b", title: "Fixed the wifi dropouts", createdAt: "2026-08-11T02:00:00.000Z" }),
		entry({ id: "c", title: "A study playlist that works", createdAt: "2026-08-18T02:00:00.000Z" }),
	];

	it("renders three rows with a mono date and the quiet dismiss", () => {
		const html = renderToStaticMarkup(<ResurfacedRows entries={rows} onDismiss={() => {}} />);
		assert.equal((html.match(/data-testid="resurfaced-row"/g) ?? []).length, 3);
		for (const row of rows) assert.ok(html.includes(row.title), row.id);
		assert.ok(html.includes("4 Aug"));
		assert.ok(html.includes('data-testid="resurfaced-dismiss"'));
		assert.ok(html.includes("Not now"));
	});

	it("does not scold: no age counts, no 'not touched', no red", () => {
		const html = renderToStaticMarkup(<ResurfacedRows entries={rows} onDismiss={() => {}} />);
		assert.ok(!/not touched|haven'?t|hasn'?t|in \d+ days|still not/i.test(html));
		assert.ok(!RED.test(html));
	});
});

describe("the resurfaced log (localStorage, survive a reload)", () => {
	it("records the shown ids and reads them back after a reload", () => {
		const storage = new MemoryStorage();
		recordResurfaced(storage, ["a", "b", "c"], NOW);
		// A reload = a fresh read of the same storage.
		const log = readResurfaceLog(storage);
		assert.deepEqual(log.map((row) => row.id), ["a", "b", "c"]);
		assert.deepEqual(recentResurfacedIds(log, NOW), ["a", "b", "c"]);
		// A dismiss records the ids again — never a duplicate.
		recordResurfaced(storage, ["a", "c"], NOW);
		assert.deepEqual(readResurfaceLog(storage).map((row) => row.id), ["a", "b", "c"]);
	});

	it("prunes stamps older than the 14-day window on the next write", () => {
		const storage = new MemoryStorage();
		const old = new Date(NOW.getTime() - 20 * DAY).toISOString();
		storage.setItem(RESURFACE_STORAGE_KEY, JSON.stringify([{ id: "old", at: old }]));
		recordResurfaced(storage, ["new"], NOW);
		assert.deepEqual(readResurfaceLog(storage).map((row) => row.id), ["new"]);
	});

	it("tolerates a corrupted or foreign stored value", () => {
		const storage = new MemoryStorage();
		storage.setItem(RESURFACE_STORAGE_KEY, "not json");
		assert.deepEqual(readResurfaceLog(storage), []);
		storage.setItem(RESURFACE_STORAGE_KEY, JSON.stringify([{ id: 1 }, { id: "ok", at: "x" }, null]));
		assert.deepEqual(readResurfaceLog(storage), [{ id: "ok", at: "x" }]);
		// No storage at all (private mode) is simply an empty log.
		assert.deepEqual(readResurfaceLog(null), []);
		recordResurfaced(null, ["a"], NOW);
	});
});

describe("TodayView's insights slot", () => {
	it("renders the supplied card above NOW, and nothing when absent", () => {
		const model = { now: [], nowMore: [], next: [] };
		const bare = renderToStaticMarkup(<TodayView model={model} />);
		assert.ok(!bare.includes('data-testid="today-insights"'));
		const filled = renderToStaticMarkup(
			<TodayView model={model} insights={<p data-testid="a-week">This week</p>} />,
		);
		const slot = filled.indexOf('data-testid="today-insights"');
		assert.ok(slot >= 0);
		assert.ok(filled.includes("This week"));
		assert.ok(slot < filled.indexOf('data-testid="today-now"'));
	});
});

describe("Settings → Waffle (SSR)", () => {
	it("replaces 06's stub with a quiet loading line until the record arrives", () => {
		const html = renderToStaticMarkup(<WaffleSection />);
		assert.ok(html.includes("Loading settings…"));
		assert.ok(!html.includes("Not configured yet."));
	});
});
