/**
 * Segment 27 · task 27.1 — the tablet pass (design §12, the four target
 * widths: 2960×1848 Galaxy Tab S9 Ultra, 1848×2960 portrait, 1280×800 small
 * laptop, 1024×1366 iPad-ish).
 *
 * Three kinds of pin, the project's usual honesty about what a test can
 * prove without a real screen:
 *
 * 1. THE PURE BREAKPOINT. `sidebarVariant(width)` decides docked/rail, so
 *    the 1024 / 1280 / 1848 matrix is pinned without a DOM. (The brief's
 *    "mocked innerWidth" — the same number the live resize listener feeds
 *    in — is exactly this function's argument.)
 * 2. THE LIVE SHELL. With a linkedom window whose `innerWidth` is mocked,
 *    `SidebarProvider` mounts, reads the width on mount, and flips variant
 *    on a `resize` event — the docked/rail switch a tablet actually
 *    experiences when it rotates.
 * 3. THE RENDER PINS. The rail's 44 px targets, the capture sheet's
 *    80dvh/640 px/scroll/contract, and the board card's long-press touch
 *    path (the attribute the pointer handlers key off, plus its pure rule).
 *
 * Hermetic: LH_DATA_DIR before the first import (the sidebar pulls the
 * settings dialog, whose barrel binds PATHS). No snapshotting — every
 * assertion reads a named attribute or class.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-tablet-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { SIDEBAR_DOCKED_MIN, sidebarVariant, SidebarProvider, useSidebar } = await import(
	"../components/sidebar.tsx"
);
const { WaffleRail, WAFFLE_NAV_ROWS } = await import("../components/waffle/nav.tsx");
const { CaptureDialogBody } = await import("../components/waffle/capture-dialog.tsx");
const { BOARD_LONG_PRESS_MS, BoardView, longPressArms } = await import(
	"../components/waffle/board-view.tsx"
);
import type { Label, Project, Section } from "../src/core/waffle/types.ts";
import type { ViewTask } from "../src/core/waffle/view-model.ts";

/** Sun 1 Nov 2026, 12:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T04:00:00.000Z");

const section: Section = { id: "s-1", projectId: "p-1", name: "Week 1", sort: null };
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
const label: Label = { id: "l-1", name: "campus", color: null };
const task: ViewTask = {
	id: "task-1",
	projectId: "p-1",
	sectionId: "s-1",
	parentId: null,
	entryId: null,
	title: "A task",
	notes: "",
	dueAt: "2026-11-02T09:00:00.000Z",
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
	createdAt: "2026-11-01T00:00:00.000Z",
	updatedAt: "2026-11-01T00:00:00.000Z",
	archivedAt: null,
	meta: {},
};

/** The full opening tag of the element carrying a testid — React's attribute
 *  order is not contractual, so assertions read the whole tag. */
function tagOf(html: string, testid: string): string {
	const i = html.indexOf(`data-testid="${testid}"`);
	assert.ok(i >= 0, `missing ${testid}`);
	return html.slice(html.lastIndexOf("<", i), html.indexOf(">", i) + 1);
}

describe("the tablet breakpoint (pure)", () => {
	it("docks at and above 1024 — every target width keeps the full sidebar", () => {
		assert.equal(SIDEBAR_DOCKED_MIN, 1024);
		assert.equal(sidebarVariant(1024), "docked", "1024×1366 iPad-ish portrait");
		assert.equal(sidebarVariant(1280), "docked", "1280×800 small laptop");
		assert.equal(sidebarVariant(1848), "docked", "Galaxy Tab S9 Ultra landscape");
		assert.equal(sidebarVariant(2960), "docked", "physical width never splits the rule");
	});

	it("collapses to the icon rail below 1024 — portrait keeps its content width", () => {
		assert.equal(sidebarVariant(1023), "rail", "one pixel below is still the rail");
		assert.equal(sidebarVariant(800), "rail");
		assert.equal(sidebarVariant(768), "rail");
		assert.equal(sidebarVariant(Number.NaN), "rail", "a missing width is the narrow truth");
	});
});

describe("the shell at a mocked innerWidth", () => {
	const dom = parseHTML("<html><body></body></html>");
	Object.assign(globalThis, {
		window: dom.window,
		document: dom.document,
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
		CustomEvent: dom.window.CustomEvent,
		Event: dom.window.Event,
		IS_REACT_ACT_ENVIRONMENT: true,
		localStorage: { getItem: () => null, setItem() {} },
	});

	const win = dom.window as unknown as { innerWidth: number; dispatchEvent: (e: unknown) => boolean };
	let root: Root | undefined;
	let host: HTMLDivElement | undefined;

	function Reader() {
		const { variant } = useSidebar();
		return <span data-testid="shell-variant">{variant}</span>;
	}

	afterEach(async () => {
		if (root !== undefined) {
			await act(async () => root?.unmount());
			root = undefined;
		}
		host?.remove();
		host = undefined;
	});

	async function mountShell() {
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () => root!.render(<SidebarProvider><Reader /></SidebarProvider>));
	}

	function liveVariant(): string {
		const frame = host?.querySelector("[data-sidebar-variant]");
		assert.ok(frame, "the shell frame carries the variant attribute");
		return frame.getAttribute("data-sidebar-variant") ?? "";
	}

	it("mounts docked at 1024 / 1280 / 1848", async () => {
		for (const width of [1024, 1280, 1848]) {
			win.innerWidth = width;
			await mountShell();
			assert.equal(liveVariant(), "docked", `${width} px docks the sidebar`);
			assert.equal(document.querySelector('[data-testid="shell-variant"]')?.textContent, "docked");
			await act(async () => root?.unmount());
			root = undefined;
			host?.remove();
			host = undefined;
		}
	});

	it("flips to the rail live when the tablet rotates below 1024, and back", async () => {
		win.innerWidth = 1848;
		await mountShell();
		assert.equal(liveVariant(), "docked");

		win.innerWidth = 1023;
		await act(async () => {
			win.dispatchEvent(new dom.window.Event("resize"));
		});
		assert.equal(liveVariant(), "rail", "portrait (1023 px) collapses to the rail");
		assert.equal(document.querySelector('[data-testid="shell-variant"]')?.textContent, "rail");

		win.innerWidth = 1848;
		await act(async () => {
			win.dispatchEvent(new dom.window.Event("resize"));
		});
		assert.equal(liveVariant(), "docked", "back to landscape re-docks");
	});
});

describe("the icon rail (below 1024)", () => {
	it("is a rail of 44 px targets — one icon per destination, labels as names", () => {
		const html = renderToStaticMarkup(
			<WaffleRail pathname="/" onCapture={() => {}} onToggleSessions={() => {}} onSettings={() => {}} />,
		);
		const rail = tagOf(html, "sidebar-rail");
		assert.ok(rail.includes('data-variant="rail"'), "the rail names its own variant");
		for (const row of WAFFLE_NAV_ROWS) {
			const tag = tagOf(html, `waffle-rail-${row.id}`);
			assert.ok(tag.includes(`aria-label="${row.label}"`), `${row.label} keeps its accessible name`);
			assert.ok(tag.includes("size-11"), `${row.label} is a 44 px target`);
		}
		assert.ok(tagOf(html, "waffle-rail-capture").includes("size-11"), "capture is a 44 px target");
		assert.ok(html.includes('data-testid="sidebar-rail-sessions"'), "sessions toggle rides the rail");
		assert.ok(html.includes('data-testid="sidebar-rail-settings"'), "settings rides the rail");
		assert.ok(rail.includes("safe-area-inset-top"), "the rail clears the status bar / display cutout");
		assert.ok(rail.includes("safe-area-inset-bottom"), "the rail clears the gesture bar");
		const sessions = tagOf(html, "sidebar-rail-sessions");
		assert.ok(sessions.includes('aria-label="Open sidebar"'), "the way back is named Open sidebar");
		assert.ok(
			html.indexOf('data-testid="sidebar-rail-sessions"') < html.indexOf('data-testid="waffle-rail-capture"'),
			"the open toggle sits at the top of the rail, not down under the gesture bar",
		);
	});

	it("marks the active destination and shows the outbox depth", () => {
		const html = renderToStaticMarkup(<WaffleRail pathname="/inbox" pending={2} />);
		assert.ok(
			tagOf(html, "waffle-rail-inbox").includes('aria-current="page"'),
			"the active row is marked",
		);
		assert.ok(!tagOf(html, "waffle-rail-today").includes("aria-current"), "the inactive row is not");
		const badge = tagOf(html, "waffle-offline-badge");
		assert.ok(badge.includes('data-count="2"'), "the rail shows the queued depth");
	});
});

describe("the capture sheet on a tablet", () => {
	it("is centred, at most 640 px wide, never taller than 80% of the visual viewport, and scrolls inside itself", () => {
		const html = renderToStaticMarkup(<CaptureDialogBody now={NOW} />);
		const dialog = tagOf(html, "capture-dialog");
		assert.ok(dialog.includes("max-h-[80dvh]"), "80dvh, not vh — the keyboard shrinks the visual viewport");
		assert.ok(dialog.includes("w-[640px]"), "the centred sheet is at most 640 px");
		assert.ok(dialog.includes("max-w-[calc(100vw-2rem)]"), "narrow viewports keep the 1rem gutters");
		assert.ok(dialog.includes("overflow-y-auto"), "the sheet scrolls internally");
		assert.ok(dialog.includes("lh-safe-bottom"), "the sheet's bottom edge clears the home indicator");
	});

	it("keeps dir=auto on the prose box and 44 px coarse-pointer targets", () => {
		const html = renderToStaticMarkup(<CaptureDialogBody now={NOW} />);
		assert.ok(tagOf(html, "capture-textarea").includes('dir="auto"'), "an Arabic thought starts on the right");
		assert.ok(html.includes("pointer-coarse:size-11"), "the small icon buttons grow to 44 px on touch");
		assert.ok(html.includes("pointer-coarse:min-h-11"), "the save row grows on touch");
	});
});

describe("the board's long-press touch path", () => {
	it("arms a finger's drag only after the hold; a mouse never waits", () => {
		assert.equal(BOARD_LONG_PRESS_MS, 350, "the platform-convention hold");
		assert.equal(longPressArms("touch", BOARD_LONG_PRESS_MS), true, "a completed hold arms the drag");
		assert.equal(longPressArms("touch", BOARD_LONG_PRESS_MS - 1), false, "a short hold is a scroll or a tap");
		assert.equal(longPressArms("pen", BOARD_LONG_PRESS_MS), true, "a pen is not a mouse");
		assert.equal(longPressArms("mouse", 0), false, "the mouse arms at pointerdown, never through this rule");
	});

	it("pins the hold on every board card and keeps vertical scroll on touch", () => {
		const html = renderToStaticMarkup(
			<BoardView tasks={[task]} sections={[section]} projects={[project]} labels={[label]} now={NOW} />,
		);
		const at = html.indexOf(`data-board-card="${task.id}"`);
		assert.ok(at >= 0, "the card carries its id for the pointer handlers");
		const card = html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
		assert.ok(card.includes(`data-long-press="${BOARD_LONG_PRESS_MS}"`), "the hold lives on the card");
		assert.ok(card.includes("touch-pan-y"), "a finger still scrolls the column vertically");
		const board = tagOf(html, "board");
		assert.ok(board.includes("sm:overflow-x-auto"), "the board scrolls inside its own pane, never the page");
		assert.ok(board.includes("sm:overscroll-x-contain"), "the board's scroll does not chain to the page");
	});
});
