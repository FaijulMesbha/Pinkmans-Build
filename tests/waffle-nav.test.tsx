/**
 * Segment 06 · task 06.1 — the Waffle nav block, the routes it points at,
 * and the settings sections this segment registers.
 *
 * Render pins (the project's SSR-test convention): `WaffleNav` is
 * presentational, so the test drives it directly with a pathname and reads
 * the markup. The pages are asserted through their COMPONENTS, not through
 * a route: `/` must render segment 10's `TodaySurface` (it replaced 06's
 * placeholder), `/graph` must return the same `Home` element `/` used to
 * return (element type + props), and both pages must stay `force-dynamic`
 * (the settings read is per navigation).
 *
 * Hermetic: LH_DATA_DIR is set before the first import (the page modules
 * pull the server barrel, whose config.ts binds PATHS at import time).
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-nav-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { WaffleNav, WAFFLE_NAV_ROWS, isActiveNavRow } = await import(
	"../components/waffle/nav.tsx"
);
const { EmptySurface } = await import("../components/waffle/empty-surface.tsx");
const { TodaySurface } = await import("../components/waffle/today-view.tsx");
const { SettingsDialogBody } = await import("../components/settings/settings-dialog.tsx");
const { Home } = await import("../components/home.tsx");
const todayModule = await import("../app/page.tsx");
const graphModule = await import("../app/graph/page.tsx");

/** The full opening tag of the element carrying a testid — React's attribute
 *  order is not contractual, so assertions read the whole tag. */
function tagOf(html: string, testid: string): string {
	const i = html.indexOf(`data-testid="${testid}"`);
	assert.ok(i >= 0, `missing ${testid}`);
	return html.slice(html.lastIndexOf("<", i), html.indexOf(">", i) + 1);
}

function navHtml(over: Partial<Parameters<typeof WaffleNav>[0]> = {}): string {
	return renderToStaticMarkup(
		<WaffleNav pathname="/" onCapture={() => {}} {...over} />,
	);
}

describe("waffle nav — rows and order (design §12.1)", () => {
	it("renders Today, Inbox, Tasks, Memory, Academic, Personal in exactly that order", () => {
		assert.deepEqual(
			WAFFLE_NAV_ROWS.map((row) => row.label),
			["Today", "Inbox", "Tasks", "Memory", "Academic", "Personal"],
		);
		const html = navHtml();
		const positions = ["today", "inbox", "tasks", "memory", "academic", "personal"].map((id) =>
			html.indexOf(`data-testid="waffle-nav-${id}"`),
		);
		for (const [i, position] of positions.entries()) {
			assert.ok(position >= 0, `row ${i} missing`);
			if (i > 0) assert.ok(position > positions[i - 1]!, "rows are out of order");
		}
	});

	it("links each row at its design destination", () => {
		const html = navHtml();
		assert.ok(tagOf(html, "waffle-nav-today").includes('href="/"'));
		assert.ok(tagOf(html, "waffle-nav-inbox").includes('href="/inbox"'));
		assert.ok(tagOf(html, "waffle-nav-tasks").includes('href="/tasks"'));
		assert.ok(tagOf(html, "waffle-nav-memory").includes('href="/memory"'));
		assert.ok(tagOf(html, "waffle-nav-academic").includes('href="/academic"'));
		assert.ok(tagOf(html, "waffle-nav-personal").includes('href="/personal"'));
	});
});

describe("waffle nav — the one gold indicator (design §12.2)", () => {
	it("active = bg-accent PLUS the 2px gold left rule; no other row carries gold", () => {
		const html = navHtml({ pathname: "/" });
		const today = tagOf(html, "waffle-nav-today");
		assert.ok(today.includes("bg-accent"), today);
		assert.ok(today.includes("border-l-lh-gold"), today);
		assert.ok(today.includes('aria-current="page"'), today);
		for (const id of ["inbox", "tasks", "memory", "academic", "personal"]) {
			const tag = tagOf(html, `waffle-nav-${id}`);
			assert.ok(!tag.includes("border-l-lh-gold"), `${id} must not carry the gold rule`);
			assert.ok(tag.includes("border-l-transparent"), `${id} must not be the active row`);
			assert.ok(!tag.includes('aria-current="page"'), `${id} must not be current`);
		}
	});

	it("follows the pathname (and stays exact on /)", () => {
		const html = navHtml({ pathname: "/inbox" });
		assert.ok(tagOf(html, "waffle-nav-inbox").includes("border-l-lh-gold"));
		assert.ok(tagOf(html, "waffle-nav-inbox").includes('aria-current="page"'));
		assert.ok(!tagOf(html, "waffle-nav-today").includes("border-l-lh-gold"));
		assert.equal(isActiveNavRow("/", "/"), true);
		assert.equal(isActiveNavRow("/graph", "/"), false);
		assert.equal(isActiveNavRow("/inbox", "/inbox"), true);
		assert.equal(isActiveNavRow("/inbox/abc", "/inbox"), true);
	});

	it("the capture row is the block's one gold-plus affordance next to the + button", () => {
		const html = navHtml();
		assert.ok(html.includes('data-testid="waffle-nav-capture"'));
		assert.ok(html.includes('data-testid="waffle-capture-plus"'));
		assert.ok(html.includes('aria-label="Capture"'));
		const captureRow = html.slice(html.indexOf('data-testid="waffle-nav-capture"'));
		assert.ok(captureRow.slice(0, 600).includes("text-lh-gold"), "the capture plus is gold");
	});
});

describe("waffle nav — projects, saved views, queued badge", () => {
	it("projects is expanded by default — the owner asked the tab to be real (2026-11-03)", () => {
		const html = navHtml();
		const projects = tagOf(html, "waffle-nav-projects");
		assert.ok(projects.includes('aria-expanded="true"'), projects);
		assert.ok(html.includes("No projects yet."), html);
	});

	it("pinned saved views render with the gold star when present", () => {
		const html = navHtml({
			savedViews: [
				{ id: "v1", name: "This week", surface: "tasks", config: {}, sort: null, pinned: true },
			],
		});
		assert.ok(html.includes("This week"));
		assert.ok(html.includes("text-lh-gold"));
		assert.ok(html.includes('href="/tasks?view=v1"'), "the pin lands on a real page, view applied");
	});

	it("the queued badge shows the count in gold and disappears at zero", () => {
		const two = navHtml({ pending: 2 });
		const badge = tagOf(two, "waffle-offline-badge");
		assert.ok(badge.includes("text-lh-gold"), badge);
		assert.ok(two.includes("2 queued"));
		const zero = navHtml({ pending: 0 });
		assert.ok(!zero.includes('data-testid="waffle-offline-badge"'));
	});

	it("the Personal row carries a quiet due count and hides it at zero", () => {
		const two = navHtml({ personalDue: 2 });
		const badge = tagOf(two, "waffle-nav-personal-due");
		const at = two.indexOf('data-testid="waffle-nav-personal-due"');
		assert.ok(two.slice(at, at + 400).includes(">2</span>"), "the count is 2");
		assert.ok(badge.includes("font-mono") && badge.includes("text-[10px]"), badge);
		assert.ok(!badge.includes("text-lh-gold"), "the due count is not gold");
		const zero = navHtml({ personalDue: 0 });
		assert.ok(!zero.includes('data-testid="waffle-nav-personal-due"'));
		const unset = navHtml();
		assert.ok(!unset.includes('data-testid="waffle-nav-personal-due"'));
	});
});

describe("routes — Today at /, the old home at /graph", () => {
	it("/ renders the real Today surface and stays dynamic", () => {
		assert.equal(todayModule.dynamic, "force-dynamic");
		// Identity, not markup: the page is a thin shell around the segment 10
		// surface. Rendering it here would need <ServerEventsProvider> — the
		// app shell's job, not the page's.
		const element = todayModule.default() as React.ReactElement;
		assert.equal(element.type, TodaySurface);
	});

	it("/graph renders the same Home component / rendered before the move", () => {
		assert.equal(graphModule.dynamic, "force-dynamic");
		// Calling the page component (a plain function — no hooks) yields the
		// element tree; asserting the TYPE is the identity check: `/graph` is
		// the old home, not a copy of its markup.
		const element = graphModule.default() as React.ReactElement<{
			initialConfigured: unknown;
			rendering: unknown;
		}>;
		assert.equal(element.type, Home);
		assert.equal(typeof element.props.initialConfigured, "boolean");
		assert.equal(typeof element.props.rendering, "boolean");
		// `/` no longer renders Home — Today is its own surface.
		const today = todayModule.default() as React.ReactElement;
		assert.notEqual(today.type, Home);
	});

	it("the EmptySurface primitive still renders its quiet one-line state", () => {
		const html = renderToStaticMarkup(<EmptySurface title="Memory" line="x" hint="y" />);
		assert.ok(html.includes('data-testid="empty-surface"'));
		assert.ok(html.includes("Memory"));
		assert.ok(html.includes(">x<") && html.includes(">y<"));
	});
});

describe("settings — the four Waffle sections are registered in order", () => {
	it("Providers … Graph, Waffle, Study, Documents, Calendar, Devices, Keyboard, General", () => {
		const html = renderToStaticMarkup(<SettingsDialogBody onClose={() => {}} />);
		const order = [
			"keys",
			"agent",
			"appearance",
			"graph",
			"waffle",
			"study",
			"documents",
			"calendar",
			"remote",
			"keyboard",
			"general",
		];
		const positions = order.map((id) => html.indexOf(`data-testid="settings-nav-${id}"`));
		for (const [i, position] of positions.entries()) {
			assert.ok(position >= 0, `settings nav ${order[i]} missing`);
			if (i > 0) assert.ok(position > positions[i - 1]!, `${order[i]} is out of order`);
		}
	});

	it("has no ML section — there is no local model to set up (cloud wave)", () => {
		const html = renderToStaticMarkup(<SettingsDialogBody onClose={() => {}} />);
		assert.ok(!html.includes('data-testid="settings-nav-ml"'), "the ML nav entry is gone");
		assert.ok(!html.includes('data-testid="section-ml"'));
		assert.ok(!html.includes(">ML<"), "no ML label in the nav");
	});
});

// Keep the temp dir cleanup last (the page modules read lazily per call, so
// nothing else needs it after this point).
process.on("exit", () => fs.rmSync(DATA_DIR, { recursive: true, force: true }));
