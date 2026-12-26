/**
 * SUBJECTS (owner, 2026-11-03) — the graph's folder-level toggles.
 *
 * Pinned with pure data: a node belongs to the subjects of the NOTES
 * sources in its provenance; chat-born nodes belong to none and are never
 * filtered; hiding one subject keeps a cross-subject node while every
 * subject off hides it; the control renders one checkbox row per subject.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { GraphNode } from "../src/core/contracts/graph.ts";
import { GraphSubjectsControl, subjectIndexFor, visibleUnderSubjects } from "../components/graph-view.tsx";

const node = (id: string, provenance: string[]): GraphNode => ({
	id,
	name: id,
	statement: id,
	aliases: [],
	createdAt: "2026-01-01T00:00:00.000Z",
	provenance: provenance.map((chatId) => ({ chatId, messageId: "m" })),
});

const NODES = [
	node("n_bm", ["src_bm"]),
	node("n_shared", ["src_bm", "src_ling"]),
	node("n_ling", ["src_ling"]),
	node("n_chat", ["chat_1"]),
];
const SUBJECTS = { src_bm: "Bahasa Melayu", src_ling: "Linguistics" };

it("maps node → subjects and counts each subject once per node", () => {
	const { list, byNode } = subjectIndexFor(NODES, SUBJECTS);
	assert.deepEqual(list, [
		{ name: "Bahasa Melayu", count: 2 },
		{ name: "Linguistics", count: 2 },
	]);
	assert.deepEqual([...byNode.get("n_shared")!].sort(), ["Bahasa Melayu", "Linguistics"]);
	assert.equal(byNode.has("n_chat"), false, "chat-born nodes have no subject");
	assert.deepEqual(subjectIndexFor(NODES, {}).list, []);
});

it("keeps a node visible while any one of its subjects is on", () => {
	const { byNode } = subjectIndexFor(NODES, SUBJECTS);
	assert.equal(visibleUnderSubjects(byNode.get("n_bm"), new Set()), true);
	assert.equal(visibleUnderSubjects(byNode.get("n_bm"), new Set(["Bahasa Melayu"])), false);
	assert.equal(
		visibleUnderSubjects(byNode.get("n_shared"), new Set(["Bahasa Melayu"])),
		true,
		"the linguistics source keeps the shared concept visible",
	);
	assert.equal(
		visibleUnderSubjects(byNode.get("n_shared"), new Set(["Bahasa Melayu", "Linguistics"])),
		false,
	);
	assert.equal(visibleUnderSubjects(undefined, new Set(["Bahasa Melayu"])), true, "chat-born stays");
});

it("renders one toggle per subject with an on/off state and a reset", () => {
	const { list } = subjectIndexFor(NODES, SUBJECTS);
	const html = renderToStaticMarkup(
		<GraphSubjectsControl
			subjects={list}
			hidden={new Set(["Bahasa Melayu"])}
			onToggle={() => {}}
			onShowAll={() => {}}
			defaultOpen
		/>,
	);
	assert.ok(html.includes('data-testid="open-subjects"'));
	assert.ok(html.includes("Subjects · 1/2"));
	assert.ok(html.includes("Bahasa Melayu") && html.includes("Linguistics"));
	assert.ok(html.includes('data-testid="subjects-show-all"'));
	assert.ok(html.includes('aria-pressed="true"') && html.includes('aria-pressed="false"'));
});
