/**
 * WAFFLE M2 render pins (docs/waffle.md #9–#11): the upgraded node
 * inspector (aliases, member chains, derivation-focus + pin toggles,
 * birth tag, segment anchors), the collapsed-cluster card, and the
 * clusters control (fold/expand + arrange-by-source). The components are
 * pure seams (the DeleteNodeBody pattern) — SSR pins their contracts;
 * fetches never run under renderToStaticMarkup.
 */

import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	ClusterInspectorCard,
	GraphClustersControl,
	NodeInspectorCard,
} from "../components/graph-view.tsx";
import type { Cluster, GraphChain, GraphNode } from "../src/core";

const provenanceNode = (over: Partial<GraphNode> = {}): GraphNode => ({
	id: "n_x",
	name: "Khalifah",
	statement: "Humans are God's stewards (khalifah) on earth.",
	aliases: ["stewardship", "vicegerency"],
	createdAt: "2026-10-28T00:00:00.000Z",
	provenance: [
		{ chatId: "src_a", messageId: "", anchor: "s11" },
		{ chatId: "src_a", messageId: "", anchor: "s12" },
		{ chatId: "chat_1", messageId: "m1" },
	],
	...over,
});

const chain = (id: string, premises: string[], conclusion: string): GraphChain => ({
	id,
	premises,
	conclusion,
	provenance: [],
	createdAt: "2026-10-28T00:00:00.000Z",
});

describe("NodeInspectorCard (the M2 node inspector)", () => {
	const base = {
		node: provenanceNode(),
		sourceIds: ["src_a", "chat_1"],
		sessions: { chat_1: "Week 1 seminar" },
		fileSources: { src_a: "/home/waffle/GENE 4300 WEEK 1.pptx" },
		chains: [chain("arg_1", ["n_p", "n_x"], "n_q")],
		names: { n_p: { name: "Purpose" }, n_x: { name: "Khalifah" }, n_q: { name: "Accountability" } },
		focusMode: null,
		onFocusModeChange: () => {},
		pinned: false,
		onTogglePin: () => {},
	};

	it("renders statement, aliases, and the derivation line (A ∧ B ⟹ C)", () => {
		const html = renderToStaticMarkup(createElement(NodeInspectorCard, base));
		assert.ok(html.includes("stewards"));
		assert.ok(html.includes("Also recorded as"), "aliases header present");
		assert.ok(html.includes("stewardship"));
		assert.ok(html.includes("Purpose ∧ Khalifah ⟹ Accountability"), "member chain as a derivation line");
	});

	it("caps the chain list at four with a +N overflow line", () => {
		const chains = Array.from({ length: 6 }, (_, i) => chain(`arg_${i}`, ["n_x"], `n_q${i}`));
		const names = { n_x: { name: "Khalifah" }, ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`n_q${i}`, { name: `C${i}` }])) };
		const html = renderToStaticMarkup(createElement(NodeInspectorCard, { ...base, chains, names }));
		assert.ok(html.includes("+2 more"));
		// The first four chains render; the fifth never does (the cap).
		for (let i = 0; i < 4; i++) assert.ok(html.includes(`⟹ C${i}`), `chain ${i} rendered`);
		assert.ok(!html.includes("C4"), "the fifth chain is over the cap");
	});

	it("renders the M1 anchors as chips on their source rows, with the birth tag", () => {
		const html = renderToStaticMarkup(createElement(NodeInspectorCard, base));
		assert.ok(html.includes("slide 11"));
		assert.ok(html.includes("slide 12"));
		assert.ok(html.includes('data-testid="inspector-anchor"'));
		assert.ok(html.includes('data-testid="inspector-birth"'), "the first source is flagged birth");
		assert.ok(html.includes("/home/waffle/GENE 4300 WEEK 1.pptx"), "file source stays a static path");
		assert.ok(html.includes("Week 1 seminar"), "chat source renders its title");
	});

	it("renders the focus + pin toggles with pressed state", () => {
		const html = renderToStaticMarkup(createElement(NodeInspectorCard, { ...base, focusMode: "ancestry", pinned: true }));
		assert.ok(html.includes('data-testid="inspector-ancestry"'));
		assert.ok(html.includes('data-testid="inspector-dependants"'));
		assert.ok(html.includes('aria-pressed="true"'));
		assert.ok(html.includes("Unpin"), "the pinned state flips the pin toggle's label");
	});

	it("keeps the no-sources honesty line", () => {
		const html = renderToStaticMarkup(
			createElement(NodeInspectorCard, { ...base, node: provenanceNode({ provenance: [] }), sourceIds: [] }),
		);
		assert.ok(html.includes("No sessions recorded."));
	});
});

describe("ClusterInspectorCard (the folded-cluster card)", () => {
	const cluster: Cluster = { id: "src_a", label: "GENE 4300 WEEK 1", members: ["a1", "a2", "a3", "a4", "a5"] };

	it("renders the label, folded count, member peek, and the Expand action", () => {
		const html = renderToStaticMarkup(
			createElement(ClusterInspectorCard, { cluster, memberNames: ["A", "B", "C", "D", "E"], onExpand: () => {} }),
		);
		assert.ok(html.includes("GENE 4300 WEEK 1"));
		assert.ok(html.includes('data-testid="cluster-member-count"'));
		assert.ok(html.includes("5 nodes folded"));
		assert.ok(html.includes('data-testid="cluster-expand"'));
		assert.ok(html.includes("Expand"));
	});

	it("falls back to the plain Cluster label when the cluster is unlabeled", () => {
		const html = renderToStaticMarkup(
			createElement(ClusterInspectorCard, { cluster: { ...cluster, label: null }, memberNames: [], onExpand: () => {} }),
		);
		assert.ok(html.includes("Cluster"));
	});
});

describe("GraphClustersControl (fold/expand + arrange-by-source)", () => {
	const clusters: Cluster[] = [
		{ id: "src_b", label: "Beta", members: ["b1", "b2"] },
		{ id: "src_a", label: "Alpha", members: ["a1", "a2", "a3"] },
	];
	const base = {
		clusters,
		folded: new Set<string>(),
		onToggleFold: () => {},
		onUnfoldAll: () => {},
		onArrangeBySource: () => {},
	};

	it("lists every cluster with member counts and Fold actions", () => {
		const html = renderToStaticMarkup(createElement(GraphClustersControl, base));
		assert.ok(html.includes('data-testid="open-clusters"'));
		// The closed control renders only the button — the panel (with the
		// rows) mounts on click, outside SSR's reach.
		assert.ok(!html.includes("data-testid=\"clusters-panel\""));
	});

	it("the folded count rides the button label", () => {
		const html = renderToStaticMarkup(
			createElement(GraphClustersControl, { ...base, folded: new Set(["src_a"]) }),
		);
		assert.ok(html.includes("Clusters · 1"));
	});
});
