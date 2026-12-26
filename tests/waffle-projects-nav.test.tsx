/**
 * The sidebar's Projects block (owner, 2026-11-03) — the tab existed but
 * had no way to add or open anything.
 *
 * Pinned: project rows are real links to /projects/:id, the active row
 * carries aria-current, the count is shown, and the "+" affordance appears
 * only when a creator is wired (the standalone render pins stay quiet).
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { WaffleNav } from "../components/waffle/nav.tsx";
import type { Project } from "../src/core/waffle/types.ts";

const PROJECTS: Project[] = [
	{
		id: "p_bm",
		parentId: null,
		kind: "project",
		name: "Bahasa Melayu",
		color: null,
		sort: null,
		archivedAt: null,
		createdAt: "2026-01-01T00:00:00.000Z",
	},
	{
		id: "p_thesis",
		parentId: null,
		kind: "area",
		name: "Thesis",
		color: "#f5b841",
		sort: null,
		archivedAt: null,
		createdAt: "2026-01-01T00:00:00.000Z",
	},
];

it("renders project links, the count, and the active row", () => {
	const html = renderToStaticMarkup(
		<WaffleNav pathname="/projects/p_bm" projects={PROJECTS} onCreateProject={async () => true} />,
	);
	assert.ok(html.includes('data-testid="waffle-project-new"'));
	assert.ok(html.includes('href="/projects/p_bm"'));
	assert.ok(html.includes('href="/projects/p_thesis"'));
	assert.ok(html.includes("Bahasa Melayu") && html.includes("Thesis"));
	assert.ok(html.includes('aria-current="page"'), "the open project is marked");
	assert.ok(html.includes(">2<"), "the project count is visible");
});

it("shows no create affordance when the standalone pin wires none", () => {
	const html = renderToStaticMarkup(<WaffleNav pathname="/" projects={PROJECTS} />);
	assert.ok(!html.includes('data-testid="waffle-project-new"'));
	assert.ok(html.includes("Bahasa Melayu"));
});
