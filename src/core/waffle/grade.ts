/**
 * GRADE ARITHMETIC (segment 13, task 13.2, design §8.6: "weighted average
 * over scored assessments; 'what do I need on the remaining X%' helper.
 * Never a judgment; a calculation.").
 *
 * PURE: no clock, no IO, no imports outside the core. The server's grade
 * route and the UI's grade card both call exactly this function, so the
 * table and the card can never disagree about the arithmetic (brief 13.2:
 * "Do not implement grade math in the route or the UI").
 *
 * WEIGHTS ARE PERCENTAGES (0–100). An assessment with a null or zero weight
 * contributes to nothing: it is neither graded weight nor remaining weight.
 * "Ungraded" means `score === null` — it counts as remaining, never as a
 * zero. A missing score therefore yields `earnedPct: null`, not 0.
 *
 * A SCORE IS POINTS OUT OF `maxScore`; when `maxScore` is null the score is
 * already a percentage. Scores are not clamped, so bonus marks count.
 *
 * `projectedPct` carries the current average on the remaining weight: with
 * nothing graded it is null (there is no average to project). The letter is
 * the conventional 10-point band over that calculated average — a lookup
 * table, not a judgment.
 */

import type { Assessment } from "./types.ts";

/** The graded shape `computeGrade` accepts: an assessment row structurally. */
export type GradeRow = Pick<Assessment, "weightPct" | "maxScore" | "score">;

/** The computed view (design §8.6, brief 13.2's pinned interface). */
export interface GradeResult {
	/** Weighted average over the graded assessments, as a percentage. */
	earnedPct: number | null;
	/** Sum of the weights that already carry a score (0–100). */
	gradedWeightPct: number;
	/** Sum of the weights still waiting for a score (0–100). */
	remainingWeightPct: number;
	/** The current average carried onto the remaining weight. */
	projectedPct: number | null;
	/** The letter band of `earnedPct`; null while nothing is graded. */
	letter: string | null;
}

function round2(value: number): number {
	return Math.round(value * 100) / 100;
}

/** One assessment's percentage, or null when it is ungraded/unweighted. */
function percentageOf(row: GradeRow): number | null {
	if (row.score === null || row.weightPct === null || row.weightPct <= 0) return null;
	if (row.maxScore !== null && row.maxScore > 0) {
		return (row.score / row.maxScore) * 100;
	}
	return row.score;
}

const LETTER_BANDS: readonly { at: number; letter: string }[] = [
	{ at: 90, letter: "A" },
	{ at: 80, letter: "B" },
	{ at: 70, letter: "C" },
	{ at: 60, letter: "D" },
	{ at: 0, letter: "F" },
];

function letterFor(percentage: number | null): string | null {
	if (percentage === null) return null;
	for (const band of LETTER_BANDS) {
		if (percentage >= band.at) return band.letter;
	}
	return "F";
}

/**
 * "WHAT DO I NEED ON THE REMAINING WEIGHT?" (design §8.6 — "a calculation,
 * never a judgment"; segment 14's grade card is the one consumer).
 *
 * Given the current rows and an overall target percentage, this solves
 *
 *     (earnedPct × gradedWeight + x × remainingWeight) / 100 = targetPct
 *
 * for x: the percentage needed on the weight still waiting for a score.
 * It calls `computeGrade` rather than re-deriving the weighted average, so
 * the card, the table and the route cannot disagree about the arithmetic.
 *
 * `null` when no weighted work remains (there is nothing left to need), and
 * when the target is not a finite number. The value is NOT clamped: above
 * 100 the target is out of reach, at or below 0 it is already secured —
 * the formatter decides how to say either, never this function. With
 * nothing graded yet, `x` is simply the target.
 */
export function neededOnRemaining(
	assessments: readonly GradeRow[],
	targetPct: number,
): number | null {
	if (!Number.isFinite(targetPct)) return null;
	const grade = computeGrade(assessments);
	if (grade.remainingWeightPct <= 0) return null;
	const earned = grade.earnedPct ?? 0;
	return round2(
		(targetPct * 100 - earned * grade.gradedWeightPct) / grade.remainingWeightPct,
	);
}

export function computeGrade(assessments: readonly GradeRow[]): GradeResult {
	let gradedWeight = 0;
	let remainingWeight = 0;
	let earnedPoints = 0;

	for (const assessment of assessments) {
		const weight = assessment.weightPct;
		if (weight === null || !Number.isFinite(weight) || weight <= 0) continue;
		const percentage = percentageOf(assessment);
		if (percentage === null) {
			remainingWeight += weight;
			continue;
		}
		gradedWeight += weight;
		earnedPoints += (weight * percentage) / 100;
	}

	const earnedPct = gradedWeight > 0 ? round2((earnedPoints / gradedWeight) * 100) : null;
	return {
		earnedPct,
		gradedWeightPct: round2(gradedWeight),
		remainingWeightPct: round2(remainingWeight),
		projectedPct: earnedPct,
		letter: letterFor(earnedPct),
	};
}
