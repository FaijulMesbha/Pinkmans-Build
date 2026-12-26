/**
 * THE GRADE CARD (segment 14, task 14.2; design §8.6, §12.3).
 *
 * Text and a thin bar — no chart library, no judgment. The card renders
 * three facts and one calculation:
 *
 *   Current 86% (B) · Graded 50% · Remaining 50%
 *   You need 74% on the remaining 50% for 80%.
 *
 * The current percentage, the weights and the letter are `computeGrade`'s
 * (segment 13, `src/core/waffle/grade.ts`); the "needed" value is
 * `neededOnRemaining`'s from the same module. This file only formats them —
 * it never re-derives a weighted average. The target is an explicit prop
 * (default 80%) because neither the design nor the plan names one.
 *
 * Presentational only: no hooks, no fetch, SSR-safe.
 */

import type { GradeResult } from "@/src/core";

/** The card's assumed overall target until a surface offers another. */
export const DEFAULT_GRADE_TARGET_PCT = 80;

export interface GradeCardProps {
	/** `computeGrade`'s result — the only arithmetic the card trusts. */
	grade: GradeResult;
	/** The overall target the "need on the rest" line speaks about. */
	targetPct?: number;
	/** `neededOnRemaining(assessments, targetPct)`; null when nothing remains. */
	neededPct?: number | null;
}

/** "86", "86.5" — no trailing `.0`, no invented precision. */
export function formatPct(value: number): string {
	const rounded = Math.round(value * 100) / 100;
	return String(rounded);
}

/** The one-line "what you need" sentence, or the honest settled variants. */
export function neededLine(
	grade: GradeResult,
	targetPct: number,
	neededPct: number | null | undefined,
): string {
	if (grade.remainingWeightPct <= 0) return "All of the weight is graded.";
	const remaining = `${formatPct(grade.remainingWeightPct)}%`;
	if (neededPct === null || neededPct === undefined) {
		return `No score needed on the remaining ${remaining}.`;
	}
	if (neededPct <= 0) return `Already at ${formatPct(targetPct)}% for the graded weight.`;
	if (neededPct > 100) {
		return `${formatPct(neededPct)}% on the remaining ${remaining} would reach ${formatPct(targetPct)}%.`;
	}
	return `You need ${formatPct(neededPct)}% on the remaining ${remaining} for ${formatPct(targetPct)}%.`;
}

function clampPct(value: number): number {
	return Math.min(100, Math.max(0, value));
}

export function GradeCard({
	grade,
	targetPct = DEFAULT_GRADE_TARGET_PCT,
	neededPct,
}: GradeCardProps) {
	const current = grade.earnedPct === null ? "—" : `${formatPct(grade.earnedPct)}%`;
	const letter = grade.letter === null ? "" : ` (${grade.letter})`;
	const barWidth = grade.earnedPct === null ? 0 : clampPct(grade.earnedPct);

	return (
		<section data-testid="grade-card" className="flex max-w-md flex-col gap-3">
			<div className="flex items-baseline gap-2">
				<span className="font-mono text-[11px] uppercase tracking-widest text-muted-foreground/60">
					Current
				</span>
				<span data-testid="grade-current" className="font-title text-2xl tracking-tight">
					{current}
					{letter}
				</span>
			</div>

			<div
				data-testid="grade-bar-track"
				className="h-1 w-full overflow-hidden rounded-full bg-border"
			>
				<div
					data-testid="grade-bar"
					className="h-1 rounded-full bg-foreground/50"
					style={{ width: `${barWidth}%` }}
				/>
			</div>

			<div className="flex flex-wrap gap-x-6 gap-y-1 font-mono text-[11px] text-muted-foreground">
				<span data-testid="grade-graded-weight">Graded {formatPct(grade.gradedWeightPct)}%</span>
				<span data-testid="grade-remaining-weight">
					Remaining {formatPct(grade.remainingWeightPct)}%
				</span>
			</div>

			<p data-testid="grade-needed" className="font-prose text-sm text-muted-foreground">
				{neededLine(grade, targetPct, neededPct)}
			</p>
		</section>
	);
}
