/**
 * Segment 15 · task 15.3 — the search UI and the palette's reused search.
 *
 * The project has no DOM harness: component tests are SSR renders plus pure
 * contracts (the same shape segment 07/10 use). What CAN be proven here is
 * everything that decides what the user sees — the 150 ms debounce constant,
 * the merged/Keyword/Meaning toggle arithmetic, where a result goes, the
 * grouping, the honest empty states, the local highlight, and the palette's
 * top-five rows. The fetch itself is one function and is exercised by the
 * route tests in waffle-search-merge.test.ts.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	CommandPalette,
	PALETTE_SEARCH_DEBOUNCE_MS,
	PALETTE_SEARCH_LIMIT,
	paletteSearchCommands,
	paletteSearchHits,
} from "../components/waffle/command-palette.tsx";
import {
	SEARCH_DEBOUNCE_MS,
	SearchBarView,
	nextSearchMode,
	searchRequestUrl,
} from "../components/waffle/search-bar.tsx";
import {
	SearchResults,
	emptySearchResponse,
	flattenSearchResponse,
	groupedHits,
	highlightParts,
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
	return {
		mode: "merged",
		semanticAvailable: true,
		tasks: [],
		entries: [],
		academic: [],
		...over,
	};
}

const render = (element: React.ReactElement): string => renderToStaticMarkup(element);

describe("search bar contracts", () => {
	it("debounces 150 ms and builds the one route URL", () => {
		assert.equal(SEARCH_DEBOUNCE_MS, 150);
		assert.equal(PALETTE_SEARCH_DEBOUNCE_MS, 150);
		assert.equal(
			searchRequestUrl("quiet café", "merged", 7),
			"/api/waffle/search?q=quiet+caf%C3%A9&mode=merged&limit=7",
		);
	});

	it("rests at merged; pressing a side forces it, pressing again releases", () => {
		assert.equal(nextSearchMode("merged", "keyword"), "keyword");
		assert.equal(nextSearchMode("merged", "meaning"), "meaning");
		assert.equal(nextSearchMode("keyword", "keyword"), "merged");
		assert.equal(nextSearchMode("meaning", "meaning"), "merged");
		assert.equal(nextSearchMode("meaning", "keyword"), "keyword");
	});

	it("renders the field, both toggle sides and the merged resting state", () => {
		const html = render(
			React.createElement(SearchBarView, {
				query: "quiet",
				mode: "merged",
				response: null,
				onQueryChange: () => {},
				onModeChange: () => {},
				onSelect: () => {},
			}),
		);
		assert.match(html, /data-testid="search-bar"/u);
		assert.match(html, /data-testid="search-input"/u);
		assert.match(html, /value="quiet"/u);
		assert.match(html, /data-testid="search-mode-keyword"/u);
		assert.match(html, /data-testid="search-mode-meaning"/u);
		assert.match(html, /data-testid="search-mode-merged"/u);
		assert.match(html, />Keyword</u);
		assert.match(html, />Meaning</u);
	});

	it("renders the forced mode as pressed and drops the merged hint", () => {
		const html = render(
			React.createElement(SearchBarView, {
				query: "quiet",
				mode: "keyword",
				response: response(),
				onQueryChange: () => {},
				onModeChange: () => {},
				onSelect: () => {},
			}),
		);
		assert.match(html, /data-testid="search-mode-keyword"[^>]*aria-pressed="true"/u);
		assert.doesNotMatch(html, /data-testid="search-mode-merged"/u);
	});
});

describe("searchTarget", () => {
	it("opens entries and tasks in their drawer", () => {
		assert.deepEqual(searchTarget(hit({ ownerType: "entry", ownerId: "e1" })), {
			kind: "drawer",
			ownerType: "entry",
			ownerId: "e1",
		});
		assert.deepEqual(searchTarget(hit({ ownerType: "task", ownerId: "t1" })), {
			kind: "drawer",
			ownerType: "task",
			ownerId: "t1",
		});
	});

	it("sends academic rows to the right course page", () => {
		assert.deepEqual(searchTarget(hit({ ownerType: "course", ownerId: "c1" })), {
			kind: "navigate",
			href: "/academic/c1",
		});
		for (const ownerType of ["assessment", "reading", "lecture"] as const) {
			assert.deepEqual(searchTarget(hit({ ownerType, ownerId: "x1", courseId: "c1" })), {
				kind: "navigate",
				href: "/academic/c1",
			});
		}
		assert.deepEqual(
			searchTarget(hit({ ownerType: "assessment", ownerId: "x1", courseId: undefined })),
			{ kind: "navigate", href: "/academic" },
		);
	});
});

describe("search result presentation", () => {
	it("groups in Tasks / Entries / Academic order", () => {
		const groups = groupedHits(
			response({
				tasks: [hit({ ownerType: "task", ownerId: "t1", id: "task:t1", title: "Pack" })],
				entries: [hit()],
				academic: [
					hit({
						ownerType: "assessment",
						ownerId: "a1",
						id: "assessment:a1",
						courseId: "c1",
						title: "Midterm",
					}),
				],
			}),
		);
		assert.deepEqual(
			groups.map((group) => group.key),
			["tasks", "entries", "academic"],
		);
		assert.deepEqual(
			groups.map((group) => group.label),
			["Tasks", "Entries", "Academic"],
		);
	});

	it("flattens the groups by score for the palette's top five", () => {
		const flat = flattenSearchResponse(
			response({
				tasks: [hit({ ownerType: "task", ownerId: "t1", id: "task:t1", score: 0.1 })],
				entries: [hit({ score: 0.3 })],
				academic: [
					hit({
						ownerType: "reading",
						ownerId: "r1",
						id: "reading:r1",
						courseId: "c1",
						score: 0.2,
					}),
				],
			}),
		);
		assert.deepEqual(
			flat.map((row) => row.id),
			["entry:e1", "reading:r1", "task:t1"],
		);
	});

	it("highlights the query terms without HTML from the server", () => {
		const parts = highlightParts("the quiet café with the good croissant", ["croissant", "café"]);
		assert.deepEqual(
			parts.filter((part) => part.hit).map((part) => part.text),
			["café", "croissant"],
		);
		assert.equal(parts.map((part) => part.text).join(""), "the quiet café with the good croissant");
		assert.deepEqual(highlightParts("plain", []), [{ text: "plain", hit: false }]);
	});

	it("renders every row with a stable id, grouped", () => {
		const html = render(
			React.createElement(SearchResults, {
				response: response({
					tasks: [hit({ ownerType: "task", ownerId: "t1", id: "task:t1", title: "Pack" })],
					entries: [hit()],
					academic: [
						hit({
							ownerType: "assessment",
							ownerId: "a1",
							id: "assessment:a1",
							courseId: "c1",
							title: "Midterm",
						}),
					],
				}),
				query: "croissant",
				onSelect: () => {},
			}),
		);
		assert.match(html, /data-testid="search-group-tasks"/u);
		assert.match(html, /data-testid="search-group-entries"/u);
		assert.match(html, /data-testid="search-group-academic"/u);
		assert.match(html, /data-hit-id="entry:e1"/u);
		assert.match(html, /data-hit-id="task:t1"/u);
		assert.match(html, /data-hit-id="assessment:a1"/u);
		assert.doesNotMatch(html, /nothing yet/u);
	});

	it("is honest about no hits", () => {
		const html = render(
			React.createElement(SearchResults, {
				response: emptySearchResponse("keyword", true),
				query: "a thing that is not there",
				onSelect: () => {},
			}),
		);
		assert.match(html, /nothing yet — try fewer words/u);
	});

	it("is honest when meaning search is unavailable", () => {
		const merged = render(
			React.createElement(SearchResults, {
				response: emptySearchResponse("merged", false),
				query: "quiet",
				onSelect: () => {},
			}),
		);
		assert.match(merged, /Meaning search is off until an embedding provider key is stored — keyword matches only\./u);

		const keyword = render(
			React.createElement(SearchResults, {
				response: emptySearchResponse("keyword", false),
				query: "quiet",
				onSelect: () => {},
			}),
		);
		assert.doesNotMatch(keyword, /Meaning search is off/u, "keyword mode never apologises");
	});
});

describe("command palette search", () => {
	it("builds the top-five rows with an owner hint", () => {
		const first = hit();
		const opened: WaffleSearchHit[] = [];
		const commands = paletteSearchCommands([first], (selected) => opened.push(selected));

		assert.equal(commands.length, 1);
		assert.equal(commands[0]?.group, "search");
		assert.equal(commands[0]?.label, "Croissant notes");
		assert.equal(commands[0]?.hint, "Entry");
		commands[0]?.run();
		assert.deepEqual(opened, [first]);
	});

	it("takes at most five, highest score first", () => {
		const entries = Array.from({ length: 7 }, (_, index) =>
			hit({ ownerId: `e${index}`, id: `entry:e${index}`, title: `Entry ${index}`, score: index / 10 }),
		);
		const top = paletteSearchHits(response({ entries }), PALETTE_SEARCH_LIMIT);
		assert.equal(top.length, 5);
		assert.deepEqual(
			top.map((row) => row.ownerId),
			["e6", "e5", "e4", "e3", "e2"],
		);
	});

	it("keeps the palette's empty state", () => {
		const html = render(
			React.createElement(CommandPalette, {
				open: true,
				commands: [],
				onClose: () => {},
			}),
		);
		assert.match(html, /Nothing matches — try fewer words\./u);
	});
});
