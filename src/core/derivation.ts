/**
 * Derivation focus — the premise ancestry / dependant descendants of one
 * node (WAFFLE M2, docs/waffle.md #9): click a node, light up everything
 * it is derived from (or everything derived from it), dim the rest.
 *
 * The walk runs over the snapshot's LOGICAL edge list (premise →
 * conclusion, the imp hop contracted — contracts/graph.ts): focus is a
 * property of inference, not of the canvas geometry. Pure + browser-safe.
 */

import type { GraphEdge } from "./contracts/graph.ts";

/** Adjacency (from → to[]) with self-loops skipped — the one guard the
 *  walks share (a self-edge adds nothing to reachability). */
function adjacency(edges: ReadonlyArray<GraphEdge>): Map<string, string[]> {
	const adj = new Map<string, string[]>();
	for (const e of edges) {
		if (e.from === e.to) continue;
		let list = adj.get(e.from);
		if (!list) adj.set(e.from, (list = []));
		list.push(e.to);
	}
	return adj;
}

/** Cycle-safe iterative BFS from `root` over `adj` (whichever direction
 *  the caller indexed). The root is ALWAYS in the returned set (it stays
 *  lit with its ancestry). A root no edge mentions still returns {root}
 *  — a standalone proposition is its own derivation. O(V+E),
 *  deterministic. */
function walk(adj: ReadonlyMap<string, string[]>, root: string): Set<string> {
	const out = new Set<string>([root]);
	const queue = [root];
	while (queue.length > 0) {
		const current = queue.shift()!;
		for (const next of adj.get(current) ?? []) {
			if (out.has(next)) continue;
			out.add(next);
			queue.push(next);
		}
	}
	return out;
}
/** Every proposition `root` is derived FROM — the full premise ancestry,
 *  transitively through the logical edges. Includes `root` itself.
 *  Ancestry follows IN-edges (premise → root): the reverse index. */
export function derivationAncestry(
	edges: ReadonlyArray<GraphEdge>,
	root: string,
): Set<string> {
	const rev = new Map<string, string[]>();
	for (const e of edges) {
		if (e.from === e.to) continue;
		let list = rev.get(e.to);
		if (!list) rev.set(e.to, (list = []));
		list.push(e.from);
	}
	return walk(rev, root);
}

/** Every proposition derived FROM `root` — the dependant descendants.
 *  Includes `root` itself. Dependants follow OUT-edges (root →
 *  conclusion): the forward adjacency. */
export function derivationDependants(
	edges: ReadonlyArray<GraphEdge>,
	root: string,
): Set<string> {
	return walk(adjacency(edges), root);
}
