/**
 * Segment 26 · task 26.2 — the board and saved views are MOUNTED.
 *
 * Render pins, the project's SSR convention: `/tasks` carries the compact
 * List/Board toggle, the board receives the sections the page already
 * fetched, the saved-view manager renders a row with its pin/hide/reorder
 * controls, and the Waffle nav shows pinned views only when one exists.
 * The move write is pinned at its existing seam (one POST per drop) because
 * the board owns the drag and the page owns the request.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot } from "react-dom/client";
import { act } from "react";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { parseHTML } from "linkedom";

import { ServerEventsProvider } from "../components/server-events.tsx";
import { WaffleNav } from "../components/waffle/nav.tsx";
import {
	SavedViews,
	visibleSidebarViews,
	type SavedViewFilter,
} from "../components/waffle/saved-views.tsx";
import { TasksView } from "../components/waffle/tasks-view.tsx";
import { boardColumns, moveTaskOnBoard } from "../components/waffle/board-view.tsx";
import TasksPage from "../app/tasks/page.tsx";
import type { Label, Project, SavedView, Section, ViewTask } from "../src/core/index.ts";

/** Sun 1 Nov 2026, 12:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T04:00:00.000Z");

const task = (over: Partial<ViewTask> = {}): ViewTask => ({
	id: "task-1",
	projectId: "p-1",
	sectionId: "s-1",
	parentId: null,
	entryId: null,
	title: "A task",
	notes: "",
	dueAt: null,
	dueHasTime: false,
	dueTimezone: null,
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

const section = (over: Partial<Section> = {}): Section => ({
	id: "s-1",
	projectId: "p-1",
	name: "Week 1",
	sort: null,
	...over,
});

const project: Project = {
	id: "p-1",
	parentId: null,
	kind: "project",
	name: "Math 201",
	color: null,
	sort: null,
	archivedAt: null,
	createdAt: "2026-11-01T00:00:00.000Z",
};

const label: Label = { id: "l-1", name: "campus", color: null };

const VIEWS: SavedView[] = [
	{ id: "v-1", name: "Math reading", surface: "tasks", config: { projectId: "p-1" }, sort: "a", pinned: true },
	{ id: "v-2", name: "Campus errands", surface: "tasks", config: { labelIds: ["l-1"] }, sort: "b", pinned: false },
];

const FILTER: SavedViewFilter = {
	projectId: null,
	labelIds: [],
	priorities: [],
	dueFrom: null,
	dueTo: null,
	q: "",
};

const TASKS = [
	task({ id: "one", title: "Read chapter 4" }),
	task({ id: "two", title: "Submit lab report", sectionId: "s-2" }),
];

const SECTIONS = [section(), section({ id: "s-2", name: "Week 2" })];

function renderPage(): string {
	return renderToStaticMarkup(
		<ServerEventsProvider>
			<TasksPage />
		</ServerEventsProvider>,
	);
}

describe("the sidebar's saved views land on a real page (26.2)", () => {
	it("a pinned view links to /tasks with that view applied, not a missing /views page", () => {
		const pinned: SavedView = { id: "v1", name: "This week", surface: "tasks", config: {}, sort: null, pinned: true };
		const html = renderToStaticMarkup(
			<WaffleNav pathname="/tasks" savedViews={[pinned]} />,
		);
		assert.ok(html.includes('href="/tasks?view=v1"'), "the link is a mounted route");
		assert.ok(!html.includes('href="/views/'), "no link to the 404 /views route");
	});
});

describe("/tasks mounts the list/board toggle (26.2)", () => {
	it("defaults to List and offers the compact toggle", () => {
		const html = renderPage();
		assert.ok(html.includes('data-testid="tasks-view-toggle"'));
		const list = html.slice(html.indexOf('data-testid="tasks-view-list"'));
		assert.ok(list.slice(0, 300).includes('aria-pressed="true"'), "List is the resting view");
		const board = html.slice(html.indexOf('data-testid="tasks-view-board"'));
		assert.ok(board.slice(0, 300).includes('aria-pressed="false"'));
		assert.ok(!html.includes('data-testid="board"'));
	});

	it("renders Board with the fetched sections when the mode says so", () => {
		const html = renderToStaticMarkup(
			<TasksView
				rows={[]}
				openCount={TASKS.length}
				mode="board"
				tasks={TASKS}
				sections={SECTIONS}
				projects={[project]}
				labels={[label]}
				now={NOW}
			/>,
		);
		assert.ok(html.includes('data-testid="board"'));
		const boardButton = html.slice(html.indexOf('data-testid="tasks-view-board"'));
		assert.ok(boardButton.slice(0, 300).includes('aria-pressed="true"'), "Board is the chosen view");
		assert.ok(html.includes('data-section-id="s-1"'), "the page's section reaches the board");
		assert.ok(html.includes('data-section-id="s-2"'));
		assert.ok(html.includes("Read chapter 4"));
		assert.ok(html.includes("Submit lab report"));
	});

	it("the column builder receives exactly the sections the page fetched", () => {
		const columns = boardColumns(TASKS, SECTIONS, { now: NOW, projects: [project], labels: [label] });
		assert.deepEqual(
			columns.map((column) => column.id),
			SECTIONS.map((candidate) => candidate.id),
		);
		assert.deepEqual(
			columns.flatMap((column) => column.rows.map((row) => row.task.id)),
			["one", "two"],
		);
	});
});

describe("/tasks mounts the saved-view manager (26.2)", () => {
	it("renders a saved-view row with pin/hide/reorder and the create form", () => {
		const html = renderToStaticMarkup(
			<SavedViews views={VIEWS} filter={FILTER} />,
		);
		assert.ok(html.includes('data-testid="saved-views"'));
		assert.equal((html.match(/data-testid="saved-view-row"/g) ?? []).length, 2);
		assert.ok(html.includes("Math reading") && html.includes("Campus errands"));
		assert.ok(html.includes('data-testid="saved-view-pin-v-1"'));
		assert.ok(html.includes('data-testid="saved-view-hide-v-2"'));
		assert.ok(html.includes('data-testid="saved-view-create"'));
	});

	it("the page renders the manager beside the list", () => {
		const html = renderPage();
		assert.ok(html.includes('data-testid="saved-views"'));
		assert.ok(html.includes("Save this filter as…"));
	});
});

/** Start a little HTTP server on an ephemeral port; returns origin + close. */
async function startServer(handler: (url: URL) => { body: unknown }): Promise<{ origin: string; close: () => Promise<void> }> {
	const server = http.createServer((request, response) => {
		const answer = handler(new URL(request.url ?? "/", "http://127.0.0.1"));
		response.writeHead(200, { "content-type": "application/json" });
		response.end(answer.body === null ? "" : JSON.stringify(answer.body));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return { origin: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

/** A linkedom window with a working pushState/replaceState/location. */
function browserWindow(): {
	window: Record<string, unknown>;
	document: Document;
	restore: () => void;
} {
	const dom = parseHTML("<html><body></body></html>");
	const window = dom.window as unknown as Record<string, unknown> & {
		location: { search: string };
		history: Record<string, unknown>;
	};
	const keys = ["window", "document", "Element", "HTMLElement", "CustomEvent"] as const;
	const previous = new Map(keys.map((key) => [key, (globalThis as Record<string, unknown>)[key]]));
	const restore = () => {
		for (const key of keys) {
			if (previous.get(key) === undefined) delete (globalThis as Record<string, unknown>)[key];
			else (globalThis as Record<string, unknown>)[key] = previous.get(key);
		}
		delete (globalThis as unknown as Record<string, unknown>).history;
	};
	Object.assign(globalThis, {
		window,
		document: dom.document,
		Element: (dom.window as unknown as Record<string, unknown>).Element,
		HTMLElement: (dom.window as unknown as Record<string, unknown>).HTMLElement,
		CustomEvent: (dom.window as unknown as Record<string, unknown>).CustomEvent,
	});
	let search = "";
	const go = (url: string) => {
		search = new URL(url, "http://host").search;
	};
	window.history = {
		pushState: (_state: unknown, _title: string, url: string) => go(url),
		replaceState: (_state: unknown, _title: string, url: string) => go(url),
	};
	Object.defineProperty(window, "location", { get: () => ({ search }), configurable: true });
	return { window, document: dom.document as unknown as Document, restore };
}

describe("/tasks follows the view param's VALUE while mounted (acceptance)", () => {
	let close: (() => Promise<void>) | undefined;
	let document: Document;
	let restoreWindow: () => void = () => {};
	const realFetch = globalThis.fetch;

	beforeEach(() => {
		Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
		const browser = browserWindow();
		document = browser.document;
		restoreWindow = browser.restore;
	});
	afterEach(async () => {
		globalThis.fetch = realFetch;
		restoreWindow();
		await close?.();
		close = undefined;
	});

	it("a mounted page applies ?view on mount, then follows a pushed address while it stays mounted", async () => {
		const view = (name: string) => ({ id: name, name, surface: "tasks", config: {}, sort: name, pinned: true });
		const server = await startServer((url) => {
			if (url.pathname === "/api/waffle/tasks") return { body: { tasks: TASKS } };
			if (url.pathname === "/api/waffle/projects") return { body: [project] };
			if (url.pathname === "/api/waffle/labels") return { body: [label] };
			if (url.pathname === "/api/waffle/sections") return { body: SECTIONS };
			if (url.pathname === "/api/waffle/views") return { body: [view("v-a"), view("v-b")] };
			return { body: [] };
		});
		close = server.close;
		globalThis.fetch = (async (input: RequestInfo | URL) =>
			realFetch(new URL(String(input), server.origin))) as typeof fetch;
		const quiet = (globalThis as unknown as { history: Record<string, unknown> });
		quiet.history = (window as unknown as { history: Record<string, unknown> }).history;

		window.history.pushState({}, "", "/tasks?view=v-a");
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		const silent = { close() {}, onOpen() {}, onEvent() {} };
		await act(async () =>
			root.render(
				<ServerEventsProvider connect={() => silent as never}>
					<TasksPage />
				</ServerEventsProvider>,
			),
		);
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 100));
		});
		const activeView = () => {
			const strip = [...document.querySelectorAll('[data-testid="tasks-active-view"]')]
				.filter((node) => node.isConnected)
				.at(-1);
			return strip?.textContent ?? "";
		};
		assert.match(activeView(), /v-a/, "?view=v-a applies on mount");

		// Already on /tasks: a pinned view link pushes a NEW address, no remount.
		await act(async () => {
			window.history.pushState({}, "", "/tasks?view=v-b");
		});
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 50));
		});
		assert.match(activeView(), /v-b/, "the pushed view takes effect without a remount");

		// A real back/forward: linkedom cannot dispatch, so the call is handed
		// the window as the event target (its listener chain is what needs a
		// working DOM).
		// linkedom's dispatchEvent needs a REAL Event object; its own
		// `new window.Event(type)` throws over a native Event as target, so
		// the plain object only carries what the page's listener reads.
		const popstate = (): { threw: boolean } => {
			try {
				(window as unknown as { dispatchEvent: (event: unknown) => void }).dispatchEvent({
					type: "popstate",
					target: window,
					currentTarget: window,
					_path: [],
					eventPhase: 0,
					bubbles: false,
					CAPTURING_PHASE: 1,
					NONE: 0,
					_getParent: null,
				});
				return { threw: false };
			} catch {
				return { threw: true };
			}
		};
		await act(async () => {
			window.history.replaceState({}, "", "/tasks");
			assert.equal(popstate().threw, false, "back/forward path runs");
		});
		assert.equal(document.querySelector('[data-testid="tasks-active-view"]'), null, "no view in the address, none applied");
		await act(async () => {
			window.history.pushState({}, "", "/tasks?view=v-b");
		});
		assert.match(activeView(), /v-b/, "the same view re-applies after being cleared");

		await act(async () => root.unmount());
	});
});

describe("the nav shows pinned views only when one exists (26.2)", () => {
	it("a quiet nav has no saved-view row", () => {
		const html = renderToStaticMarkup(
			<WaffleNav pathname="/tasks" savedViews={[]} onCapture={() => {}} />,
		);
		assert.ok(!html.includes("★"));
	});

	it("a pinned view reaches the block, a hidden one does not", () => {
		const views: SavedView[] = [
			...VIEWS,
			{ id: "v-hidden", name: "Hidden view", surface: "tasks", config: { hidden: true }, sort: "c", pinned: true },
			{ id: "v-unpinned", name: "Unpinned view", surface: "tasks", config: {}, sort: "d", pinned: false },
		];
		const visible = visibleSidebarViews(views);
		assert.deepEqual(visible.map((view) => view.id), ["v-1"]);
		const html = renderToStaticMarkup(
			<WaffleNav pathname="/tasks" savedViews={visible} onCapture={() => {}} />,
		);
		assert.ok(html.includes("Math reading"));
		assert.ok(html.includes("★"));
		// Pinned + visible only: an unpinned or hidden view stays out of the block.
		assert.ok(!html.includes("Campus errands"));
		assert.ok(!html.includes("Hidden view") && !html.includes("Unpinned view"));
	});
});

describe("a drop still posts once (26.2)", () => {
	it("one move request, carrying the section and an idempotency key", async () => {
		const calls: { url: string; init: RequestInit }[] = [];
		const fetchImpl = (async (url: string, init: RequestInit = {}) => {
			calls.push({ url: String(url), init });
			return Response.json({ id: "one" });
		}) as typeof fetch;
		assert.equal(
			await moveTaskOnBoard("one", { projectId: "p-1", sectionId: "s-2" }, fetchImpl),
			true,
		);
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.url, "/api/waffle/tasks/one/move");
		assert.deepEqual(JSON.parse(String(calls[0]?.init.body)) as unknown, {
			projectId: "p-1",
			sectionId: "s-2",
		});
		assert.ok((new Headers(calls[0]?.init.headers).get("Idempotency-Key") ?? "").length > 0);
	});
});
