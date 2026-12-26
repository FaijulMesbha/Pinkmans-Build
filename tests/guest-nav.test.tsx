/**
 * The guest session's pruned nav (guest-session wave, 2026-11-03).
 *
 * A non-technical friend on the guest server gets the ORIGINAL LearnHarness
 * surface only. Three pins:
 *
 * 1. THE GUEST BLOCK. `GuestNavBlock` is the LearnHarness label + one Graph
 *    row — no Capture, no Projects, none of the five Waffle rows.
 * 2. THE GUEST RAIL. `WaffleRail` with `guest` drops the gold capture and the
 *    five icon rows, keeps the hamburger / settings, and shows one Graph
 *    glyph.
 * 3. THE SHARED RULE. `isActiveNavRow` is unchanged — the guest row and the
 *    owner rows light on the same pure predicate.
 *
 * Hermetic: pure render pins over `renderToStaticMarkup`, no network, no
 * window — the same harness as the other nav pins.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GuestNavBlock, WaffleRail, isActiveNavRow } from "../components/waffle/nav.tsx";

it("the guest block renders the Graph row and none of the owner's chrome", () => {
	const html = renderToStaticMarkup(<GuestNavBlock pathname="/graph" />);
	assert.ok(html.includes('data-testid="guest-nav-graph"'), "the one Graph row");
	assert.ok(html.includes('href="/graph"'), "it links to the graph");
	assert.ok(html.includes('aria-current="page"'), "the active destination is marked");
	assert.ok(html.includes(">LearnHarness<") && html.includes(">Graph<"), "block label + row label");
	assert.ok(!html.includes('data-testid="waffle-nav-capture"'), "no capture row");
	assert.ok(!html.includes('data-testid="waffle-nav-projects"'), "no projects row");
	for (const row of ["today", "inbox", "tasks", "memory", "academic"]) {
		assert.ok(!html.includes(`data-testid="waffle-nav-${row}"`), `no ${row} row`);
	}
});

it("the guest rail hides capture and the Waffle rows, shows the Graph glyph", () => {
	const html = renderToStaticMarkup(
		<WaffleRail pathname="/graph" guest onToggleSessions={() => {}} onSettings={() => {}} />,
	);
	const graph = html.indexOf('data-testid="waffle-rail-graph"');
	assert.ok(graph >= 0, "the dedicated Graph link rides the rail");
	const link = html.slice(html.lastIndexOf("<", graph), html.indexOf(">", graph) + 1);
	assert.ok(link.includes('aria-label="Graph"'), "the glyph keeps its accessible name");
	assert.ok(link.includes("size-11"), "it is a 44 px target like the rest of the rail");
	assert.ok(link.includes('aria-current="page"'), "the active graph is marked");
	assert.ok(!html.includes('data-testid="waffle-rail-capture"'), "no gold capture on the guest rail");
	for (const row of ["today", "inbox", "tasks", "memory", "academic"]) {
		assert.ok(!html.includes(`data-testid="waffle-rail-${row}"`), `no ${row} glyph`);
	}
	assert.ok(html.includes('data-testid="sidebar-rail-sessions"'), "the sessions toggle stays");
	assert.ok(html.includes('data-testid="sidebar-rail-settings"'), "settings stays");
});

it("isActiveNavRow is still exported and unchanged", () => {
	assert.equal(isActiveNavRow("/graph", "/graph"), true);
	assert.equal(isActiveNavRow("/graph/node/n1", "/graph"), true, "children light the destination");
	assert.equal(isActiveNavRow("/", "/"), true, "root only on itself");
	assert.equal(isActiveNavRow("/inbox", "/graph"), false);
	assert.equal(isActiveNavRow("/chat/abc", "/"), false, "a session never lights root");
});
