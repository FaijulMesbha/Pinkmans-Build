/**
 * Arrange by source (WAFFLE M2, docs/waffle.md #11) — the one-shot
 * layered layout behind the graph's "Arrange by source" action: every
 * birth-source cluster becomes a COLUMN, its members stacked inside it,
 * orphans (no cluster / below the hull floor) in a trailing column.
 *
 * Pure + deterministic + browser-safe: same nodes/clusters/previous
 * ledger in, same positions out. Deliberately NOT dagre — the ask is
 * source grouping, not dependency routing; a fixed-column stack is
 * readable, O(n log n), and testable without a layout engine.
 *
 * The result is a VIEW arrangement: the caller owns whether it lands in
 * the positions ledger (the graph view persists it immediately — an
 * explicit user action, like a drag commit).
 */

import type { Cluster, Position } from "./contracts/graph.ts";

export interface ArrangeBySourceOptions {
	/** Column pitch, world units (default 140 ≈ 3.5 link distances). */
	columnSpacing?: number;
	/** Vertical pitch between stacked members, world units (default 36). */
	rowSpacing?: number;
}

const DEFAULT_COLUMN_SPACING = 140;
const DEFAULT_ROW_SPACING = 36;

/**
 * Positions for EVERY node in `nodes`. Columns order by cluster label
 * (unlabeled clusters last, by id — deterministic even while labels
 * churn); a cluster's members stack by id around the column's previous
 * centroid, so re-arranging displaces each group as little as the
 * grouping allows. The whole arrangement is then translated to keep the
 * previous graph centroid — the camera stays roughly on the graph.
 */
export function arrangeBySource(
	nodes: ReadonlyArray<{ id: string }>,
	clusters: ReadonlyArray<Pick<Cluster, "id" | "label" | "members">>,
	previous: ReadonlyMap<string, Position>,
	options: ArrangeBySourceOptions = {},
): Map<string, Position> {
	const columnSpacing = options.columnSpacing ?? DEFAULT_COLUMN_SPACING;
	const rowSpacing = options.rowSpacing ?? DEFAULT_ROW_SPACING;

	// Partition: cluster id → its members that exist; then everyone left
	// over (unclustered propositions, imp nodes without a cluster) is the
	// trailing orphan column. A member in two clusters (cannot happen —
	// the partition is a partition) takes the first.
	const memberCluster = new Map<string, string>();
	const columns: string[][] = [];
	for (const cluster of clusters) {
		const members = cluster.members.filter((id) => !memberCluster.has(id));
		if (members.length === 0) continue;
		for (const id of members) memberCluster.set(id, cluster.id);
		columns.push(members);
	}
	const clustered = new Set(memberCluster.keys());
	const orphans = nodes.map((n) => n.id).filter((id) => !clustered.has(id));
	if (orphans.length > 0) columns.push(orphans);

	// Column order: labeled clusters by label, then unlabeled by id, then
	// the orphan column LAST (it has no source to sort by). Orphan column
	// carries a sentinel id that cannot collide ("�" prefix is not a
	// valid cluster id shape — cluster ids are chat ids / src_ / hashes).
	const orderOf = new Map<number, number>();
	const sortKey = (index: number): string => {
		const members = columns[index]!;
		const id = memberCluster.get(members[0]!) ?? "\u0000orphans";
		const label = clusters.find((c) => c.id === id)?.label;
		if (label == null) return `\u0001${id}`;
		return `0${label}`;
	};
	columns
		.map((_, i) => i)
		.sort((a, b) => sortKey(a).localeCompare(sortKey(b)) || a - b)
		.forEach((columnIndex, position) => orderOf.set(columnIndex, position));

	// Previous centroid (fallback origin) — the arrangement re-centers on
	// it so the camera does not jump.
	let prevCx = 0;
	let prevCy = 0;
	if (previous.size > 0) {
		for (const p of previous.values()) {
			prevCx += p.x;
			prevCy += p.y;
		}
		prevCx /= previous.size;
		prevCy /= previous.size;
	}

	// Column x by sorted position; member stack centered on the column's
	// own previous centroid y (fallback: the graph centroid y).
	const out = new Map<string, Position>();
	columns.forEach((members, index) => {
		const position = orderOf.get(index)!;
		const x = position * columnSpacing;
		let sumY = 0;
		let found = 0;
		for (const id of members) {
			const p = previous.get(id);
			if (!p) continue;
			sumY += p.y;
			found++;
		}
		const centerY = found > 0 ? sumY / found : prevCy;
		const sorted = [...members].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
		sorted.forEach((id, row) => {
			out.set(id, { x, y: centerY + (row - (sorted.length - 1) / 2) * rowSpacing });
		});
	});

	// Translate to keep the previous centroid. Orphan-only first layout
	// (previous empty) centers columns on the origin instead.
	let sumX = 0;
	for (const p of out.values()) sumX += p.x;
	const arrangedCx = out.size > 0 ? sumX / out.size : 0;
	const dx = previous.size > 0 ? prevCx - arrangedCx : -arrangedCx;
	if (dx !== 0) for (const p of out.values()) p.x += dx;
	return out;
}
