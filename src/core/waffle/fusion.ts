/**
 * WAFFLE CORE — search result fusion (segment 15, plan 15.2, design §8.7).
 *
 * Merged search is reciprocal-rank fusion of two ranked lists — keyword
 * (FTS5 bm25) and meaning (cosine over provider embeddings) — with `k = 60`,
 * then a SMALL recency boost. RRF is used instead of blending the raw
 * scores because bm25 and cosine are not on the same scale: the rank is the
 * only honest common currency. An owner that appears in both lists is
 * deduped and keeps the sum of both contributions, which is exactly why
 * "the quiet café" can surface an entry whose title never says café.
 *
 * PURE and deterministic: the caller supplies the lists and a recency map
 * keyed by `ownerKey()`; sorting ties fall back to owner type + id so the
 * same query twice returns the same order, which the tests pin.
 *
 * `WaffleSearchHit` is the shared result shape. It extends segment 03's
 * `SearchHit` (owner, title, snippet, score, kind, updatedAt) with the
 * stable grouping id and the two fields the UI needs: a due stamp for tasks
 * and the course id that academic rows navigate through.
 */

import type { OwnerType, SearchHit } from "./types.ts";

export type SearchMode = "keyword" | "meaning" | "merged";

/** One hit from either ranking function — lower rank is better. */
export interface RankedHit {
	ownerType: OwnerType;
	ownerId: string;
	score: number;
}

/** One fused row: RRF score plus the ranks it came from (null = absent). */
export interface FusedHit {
	ownerType: OwnerType;
	ownerId: string;
	score: number;
	keywordRank: number | null;
	semanticRank: number | null;
}

/** Design §8.7: reciprocal-rank fusion with k = 60. */
export const RRF_K = 60;

/** One 1/60 tail contribution ≈ 0.0167; 0.005 is under a third of it. */
export const RECENCY_BOOST = 0.005;

/** Recency decays linearly to zero over this many days. */
export const RECENCY_WINDOW_DAYS = 30;

const DAY_MS = 86_400_000;

/** The stable grouping/dedupe key: `ownerType:ownerId`. */
export function ownerKey(ownerType: OwnerType, ownerId: string): string {
	return `${ownerType}:${ownerId}`;
}

/**
 * Recency in [0, 1] from a stored ISO instant: 1 for the last moments, 0 at
 * `windowDays` old (and for a missing/invalid stamp). Linear on purpose —
 * predictable beats clever for a boost this small.
 */
export function recencyWeight(
	at: string | null | undefined,
	now: Date,
	windowDays: number = RECENCY_WINDOW_DAYS,
): number {
	if (at === null || at === undefined || at === "") return 0;
	const stamp = Date.parse(at);
	if (Number.isNaN(stamp)) return 0;
	const age = now.getTime() - stamp;
	if (age <= 0) return 1;
	const windowMs = Math.max(1, windowDays) * DAY_MS;
	return Math.max(0, 1 - age / windowMs);
}

export interface FusionOptions {
	/** RRF k; defaults to `RRF_K`. */
	k?: number;
	/** Recency in [0, 1] keyed by `ownerKey()`. */
	recency?: ReadonlyMap<string, number>;
	/** Additive boost cap; defaults to `RECENCY_BOOST`. */
	recencyBoost?: number;
}

/**
 * Fuse ranked lists. Each list contributes `1 / (k + rank)` for the first
 * occurrence of an owner in that list; duplicates inside one list are
 * ignored (a search function must not double-count). Deterministic order:
 * score descending, then owner type, then owner id.
 */
export function reciprocalRankFusion(
	lists: readonly (readonly RankedHit[])[],
	options: FusionOptions = {},
): FusedHit[] {
	const k = options.k ?? RRF_K;
	const boost = options.recencyBoost ?? RECENCY_BOOST;
	const recency = options.recency;
	const fused = new Map<string, FusedHit>();

	lists.forEach((list, listIndex) => {
		const seen = new Set<string>();
		list.forEach((hit, position) => {
			const key = ownerKey(hit.ownerType, hit.ownerId);
			if (seen.has(key)) return;
			seen.add(key);
			const existing = fused.get(key);
			const rank = position + 1;
			const contribution = 1 / (k + rank);
			if (existing === undefined) {
				fused.set(key, {
					ownerType: hit.ownerType,
					ownerId: hit.ownerId,
					score: contribution,
					keywordRank: listIndex === 0 ? rank : null,
					semanticRank: listIndex === 1 ? rank : null,
				});
				return;
			}
			existing.score += contribution;
			if (listIndex === 0) existing.keywordRank = rank;
			else existing.semanticRank = rank;
		});
	});

	const rows = [...fused.values()];
	for (const row of rows) {
		const weight = recency?.get(ownerKey(row.ownerType, row.ownerId)) ?? 0;
		row.score += boost * Math.max(0, Math.min(1, weight));
	}
	rows.sort(
		(a, b) =>
			b.score - a.score ||
			a.ownerType.localeCompare(b.ownerType) ||
			a.ownerId.localeCompare(b.ownerId),
	);
	return rows;
}

/** One search result as the route and the UI see it. */
export interface WaffleSearchHit extends SearchHit {
	/** Stable grouping id, `ownerType:ownerId`. */
	id: string;
	/** Task/assessment/reading due instant, when the owner has one. */
	dueAt?: string;
	/** Academic rows navigate through their course. */
	courseId?: string;
}

/** `searchAll`'s result. `semanticAvailable` is false when the model is not
 *  provisioned, so the UI can say so instead of pretending. */
export interface SearchResults {
	results: WaffleSearchHit[];
	mode: SearchMode;
	semanticAvailable: boolean;
}
