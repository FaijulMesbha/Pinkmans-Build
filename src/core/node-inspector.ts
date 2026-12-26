/**
 * Node inspector helpers (WAFFLE M2, docs/waffle.md #9) — the pure half
 * of the upgraded detail card: anchor labels, member chains, birth
 * source, and the per-source anchor grouping the card renders.
 *
 * Anchors are the M1 parsed-source segment ids riding ProvenancePoint
 * ("p3" = PDF page 3, "s5" = slide 5, "sec2" = section 2). Pure +
 * browser-safe; the barrel exports these.
 */

import type { GraphChain, GraphNode } from "./contracts/graph.ts";

/**
 * "p3" → "page 3", "s12" → "slide 12", "sec2" → "section 2".
 * A bare number keeps the slide reading (the dominant M1 kind); an
 * unrecognized scheme renders raw — honest, never guessed.
 */
export function formatAnchorLabel(anchor: string): string {
	const m = /^(p|s|sec)(\d+)$/.exec(anchor);
	if (!m) return anchor;
	if (m[1] === "p") return `page ${m[2]}`;
	if (m[1] === "s") return `slide ${m[2]}`;
	return `section ${m[2]}`;
}

/** The chains that cite this node — as a premise or as the conclusion —
 *  deterministically by chain id. */
export function chainsTouching(
	nodeId: string,
	chains: ReadonlyArray<GraphChain>,
): GraphChain[] {
	return chains
		.filter((c) => c.conclusion === nodeId || c.premises.includes(nodeId))
		.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** One chain as the inspector's derivation line: "A ∧ B ⟹ C" (names;
 *  unknown ids fall back raw — the formatChainLine law). Premises sort
 *  by id, the same determinism as every chain rendering. */
export function formatDerivationLine(
	chain: Pick<GraphChain, "premises" | "conclusion">,
	names: Readonly<Record<string, { name: string }>>,
): string {
	const nameOf = (id: string) => names[id]?.name ?? id;
	return `${[...chain.premises].sort().map(nameOf).join(" ∧ ")} ⟹ ${nameOf(chain.conclusion)}`;
}

/** The node's birth source (provenance[0].chatId — birthSessionOf's
 *  rule), or null when nothing is recorded. */
export function birthSourceOf(node: Pick<GraphNode, "provenance">): string | null {
	return node.provenance[0]?.chatId ?? null;
}

/** sourceId → the deduped segment anchors recorded for THIS node from
 *  THAT source (first-seen order — ledger order). Sources without any
 *  anchor are absent. The card deep-links chats and labels file anchors
 *  from this map. */
export function anchorsBySource(
	node: Pick<GraphNode, "provenance">,
): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const pt of node.provenance) {
		if (!pt.anchor) continue;
		const list = out.get(pt.chatId);
		if (list === undefined) out.set(pt.chatId, [pt.anchor]);
		else if (!list.includes(pt.anchor)) list.push(pt.anchor);
	}
	return out;
}
