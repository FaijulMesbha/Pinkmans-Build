/**
 * GUEST SHARED VIEW (guest-session wave, 2026-11-03) — the graph page's
 * My graph | Shared toggle and the read-only suppression.
 *
 * In guest mode the graph page offers a toggle between the guest's own
 * (editable) graph and the OWNER's snapshot (fetched from
 * /api/graph?source=shared, stamped readOnly). The chrome row is the
 * pure seam (the render-graph-chrome pattern): SSR pins the toggle's
 * presence/pressed state, the import container's suppression in shared
 * view, and the fetch-URL helper. The full GraphView is too heavy to
 * mount here — its guards (pins, arrange, onCommit, costs/status) are
 * plain early-returns on the same derived `readOnly`.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GraphChromeRow, sharedGraphUrl } from "../components/graph-view.tsx";
import type { GraphRenderSettings } from "../components/graph-canvas.ts";

/** Ref doubles — the SSR harness never attaches them. */
const ref = { current: null };

const PROPS = {
	query: "",
	onQuery: () => {},
	noMatch: false,
	importing: false,
	searchInputRef: ref,
	fileInputRef: ref,
	onImportFiles: () => {},
	settings: {} as GraphRenderSettings,
	changeSettings: () => {},
	onOpenChains: () => {},
};

describe("GraphChromeRow — the My graph | Shared toggle (guest wave)", () => {
	it("guest mode, own graph: the toggle renders unpressed (label = where you'd go) beside Import", () => {
		const html = renderToStaticMarkup(
			createElement(GraphChromeRow, {
				...PROPS,
				isEmpty: false,
				sharedAvailable: true,
				onToggleShared: () => {},
			}),
		);
		assert.ok(html.includes('data-testid="graph-shared-toggle"'), "the toggle chip renders in guest mode");
		assert.ok(html.includes('aria-pressed="false"'), "own graph = not pressed");
		assert.ok(html.includes("View shared graph"), "the label names the state you'd switch INTO");
		assert.ok(html.includes('data-testid="import-notes"'), "own mode keeps the import entry point");
	});

	it("shared view: the toggle reads pressed (Shared · read-only) and the import container is gone", () => {
		const html = renderToStaticMarkup(
			createElement(GraphChromeRow, {
				...PROPS,
				isEmpty: false,
				shared: true,
				sharedAvailable: true,
				onToggleShared: () => {},
			}),
		);
		assert.ok(html.includes('data-testid="graph-shared-toggle"'));
		assert.ok(html.includes('aria-pressed="true"'), "shared view = pressed");
		assert.ok(html.includes("Shared · read-only"), "the label names the current read-only state");
		assert.ok(
			!html.includes('data-testid="import-notes"'),
			"no import into a graph that won't persist — the guest imports into their own graph",
		);
	});

	it("the toggle renders on an EMPTY own graph too (the empty graph is when the guest needs the way in)", () => {
		const html = renderToStaticMarkup(
			createElement(GraphChromeRow, {
				...PROPS,
				isEmpty: true,
				sharedAvailable: true,
				onToggleShared: () => {},
			}),
		);
		assert.ok(html.includes('data-testid="graph-shared-toggle"'));
		assert.ok(html.includes('data-testid="import-notes"'), "the empty-graph entry point stays");
	});

	it("owner mode (sharedAvailable falsy): no toggle renders, import untouched", () => {
		const html = renderToStaticMarkup(createElement(GraphChromeRow, { ...PROPS, isEmpty: false }));
		assert.ok(!html.includes('data-testid="graph-shared-toggle"'), "the toggle only exists for guests");
		assert.ok(!html.includes("View shared graph"));
		assert.ok(html.includes('data-testid="import-notes"'));
	});
});

describe("sharedGraphUrl — the fetch seam (guest wave)", () => {
	it("own graph fetches /api/graph; shared fetches the owner's snapshot", () => {
		assert.equal(sharedGraphUrl(false), "/api/graph");
		assert.equal(sharedGraphUrl(true), "/api/graph?source=shared");
	});
});
