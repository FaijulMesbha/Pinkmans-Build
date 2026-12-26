/**
 * Segment 26 · task 26.5 — insights on the empty Today surface.
 *
 * Today's fallback used to replace the whole view with `EmptySurface`, which
 * dropped the "This week" card. The surface now accepts one compact card in
 * an optional slot, and the connected fallback passes the same
 * `InsightsCardHost` the full view mounts. These pins hold the primitive and
 * the empty-day composition (the connected fetch is an effect, so the host
 * itself renders nothing on the server — as every host in this project does).
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { EmptySurface } from "../components/waffle/empty-surface.tsx";
import { InsightsCard, type WeekStatsView } from "../components/waffle/insights-card.tsx";
import { TodayView } from "../components/waffle/today-view.tsx";

const STATS: WeekStatsView = {
	completed: 4,
	captured: 9,
	added: 6,
	overdueTrend: -1,
	perCourse: [{ courseId: "c-1", code: "MATH201", open: 2 }],
};

const EMPTY_MODEL = { now: [], nowMore: [], next: [] };

describe("EmptySurface carries one compact card (26.5)", () => {
	it("renders the insights card inside the quiet surface", () => {
		const html = renderToStaticMarkup(
			<EmptySurface
				testid="today-empty"
				title="Today"
				line="Nothing scheduled yet."
				hint="Press ⌘⇧Space to capture"
				insights={<InsightsCard stats={STATS} />}
			/>,
		);
		assert.ok(html.includes('data-testid="today-empty"'));
		assert.ok(html.includes('data-testid="empty-surface-insights"'));
		assert.ok(html.includes('data-testid="insights-card"'), "the card is present");
		assert.ok(html.includes("This week"));
		assert.ok(html.includes("4") && html.includes("9"), "the numbers render");
	});

	it("stays one quiet line when no card is supplied", () => {
		const html = renderToStaticMarkup(<EmptySurface title="Inbox" line="x" hint="y" />);
		assert.ok(!html.includes('data-testid="empty-surface-insights"'));
		assert.ok(!html.includes('data-testid="insights-card"'));
	});
});

describe("the empty day still shows the week (26.5)", () => {
	it("TodayView renders the insights card on an empty model", () => {
		const html = renderToStaticMarkup(
			<TodayView
				model={EMPTY_MODEL}
				now={new Date("2026-11-01T04:00:00.000Z")}
				insights={<InsightsCard stats={STATS} defaultOpen={false} />}
			/>,
		);
		assert.ok(html.includes('data-testid="today-insights"'));
		assert.ok(html.includes('data-testid="insights-card"'));
		assert.ok(html.includes("Nothing due today."));
	});
});
