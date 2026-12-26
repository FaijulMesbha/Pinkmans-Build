/**
 * Segment 26 · task 26.3 — the search bar is MOUNTED at `/memory`.
 *
 * The segment-15 bar shipped with its contracts but no host page (deviation
 * 27). These pins prove the mount and the three behaviours the brief names:
 * the bar renders and debounces, a result selects the entry drawer or the
 * task drawer, and the empty state is honest when meaning search is off.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import MemoryPage from "../app/memory/page.tsx";
import { SEARCH_DEBOUNCE_MS, SearchBarView } from "../components/waffle/search-bar.tsx";
import {
	SearchResults,
	emptySearchResponse,
	groupedHits,
	searchTarget,
	type GroupedSearchResponse,
} from "../components/waffle/search-results.tsx";
import type { WaffleSearchHit } from "../src/core/index.ts";

const hit = (over: Partial<WaffleSearchHit> = {}): WaffleSearchHit => ({
	ownerType: "entry",
	ownerId: "e1",
	id: "entry:e1",
	title: "Croissant notes",
	snippet: "the quiet café with the good croissant",
	score: 0.5,
	kind: "note",
	updatedAt: null,
	...over,
});

function response(over: Partial<GroupedSearchResponse> = {}): GroupedSearchResponse {
	return { mode: "merged", semanticAvailable: true, tasks: [], entries: [], academic: [], ...over };
}

describe("/memory mounts the search bar (26.3)", () => {
	it("renders the field, the Keyword/Meaning toggle and the page's quiet line", () => {
		const html = renderToStaticMarkup(<MemoryPage />);
		assert.ok(html.includes('data-testid="search-bar"'));
		assert.ok(html.includes('data-testid="search-input"'));
		assert.ok(html.includes('data-testid="search-mode-keyword"'));
		assert.ok(html.includes('data-testid="search-mode-meaning"'));
		assert.ok(html.includes(">Keyword<") && html.includes(">Meaning<"));
		assert.ok(html.includes('data-testid="memory-placeholder"'), "the collections placeholder stays");
		assert.ok(html.includes("Press ⌘⇧Space to capture"));
		assert.ok(html.includes(">Memory<"));
	});

	it("keeps the 150 ms debounce contract", () => {
		assert.equal(SEARCH_DEBOUNCE_MS, 150);
	});

	it("hides the results region until there is a query", () => {
		const html = renderToStaticMarkup(
			<SearchBarView
				query="   "
				mode="merged"
				response={response({ entries: [hit()] })}
				onQueryChange={() => {}}
				onModeChange={() => {}}
				onSelect={() => {}}
			/>,
		);
		assert.ok(html.includes('data-testid="search-bar"'));
		assert.ok(!html.includes('data-testid="search-results"'));
	});
});

describe("a result opens the right drawer (26.3)", () => {
	it("an entry hit targets the entry drawer", () => {
		assert.deepEqual(searchTarget(hit({ ownerType: "entry", ownerId: "e1" })), {
			kind: "drawer",
			ownerType: "entry",
			ownerId: "e1",
		});
	});

	it("a task hit targets the task drawer", () => {
		assert.deepEqual(searchTarget(hit({ ownerType: "task", ownerId: "t1", id: "task:t1" })), {
			kind: "drawer",
			ownerType: "task",
			ownerId: "t1",
		});
	});

	it("groups tasks and entries separately so the drawer choice is unambiguous", () => {
		const rows = groupedHits(
			response({
				tasks: [hit({ ownerType: "task", ownerId: "t1", id: "task:t1", title: "Pack" })],
				entries: [hit()],
			}),
		).filter((group) => group.hits.length > 0);
		assert.deepEqual(
			rows.map((group) => group.key),
			["tasks", "entries"],
		);
		const html = renderToStaticMarkup(
			<SearchResults
				response={response({
					tasks: [hit({ ownerType: "task", ownerId: "t1", id: "task:t1", title: "Pack" })],
					entries: [hit()],
				})}
				query="croissant"
				onSelect={() => {}}
			/>,
		);
		assert.ok(html.includes('data-testid="search-group-tasks"'));
		assert.ok(html.includes('data-testid="search-group-entries"'));
	});
});

describe("the empty state is honest when meaning is unavailable (26.3)", () => {
	it("says meaning search is off in merged mode", () => {
		const html = renderToStaticMarkup(
			<SearchResults
				response={emptySearchResponse("merged", false)}
				query="quiet"
				onSelect={() => {}}
			/>,
		);
		assert.ok(html.includes('data-testid="search-semantic-unavailable"'));
		assert.ok(html.includes("Meaning search is off until an embedding provider key is stored — keyword matches only."));
	});

	it("never apologises in keyword mode", () => {
		const html = renderToStaticMarkup(
			<SearchResults
				response={emptySearchResponse("keyword", false)}
				query="quiet"
				onSelect={() => {}}
			/>,
		);
		assert.ok(!html.includes("Meaning search is off"));
		assert.ok(html.includes("nothing yet — try fewer words"));
	});
});
