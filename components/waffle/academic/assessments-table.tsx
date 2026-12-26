/**
 * THE ASSESSMENTS TABLE (segment 14, task 14.2; design §8.6, §12.3).
 *
 * Due order (undated last), then weight / score / status. The score and the
 * status are edited IN PLACE: an input that PATCHes on blur/Enter and a
 * status select that PATCHes on change. A row click opens the linked task's
 * drawer (the assessment is never a second place to complete the task), and
 * the linked task's checkbox posts the completion that flips `open` →
 * `submitted` on the next refetch — the server owns the linkage, the table
 * only asks.
 *
 * At 390 px the table becomes stacked rows (`md:hidden`); at 1280 px it is a
 * real table (`hidden md:table`). Both render the same sorted data, so the
 * two layouts can never drift.
 *
 * Presentational by law: the surface owns fetching and the PATCH/POST.
 */

import type { Assessment } from "@/src/core";
import { VIEW_TIME_ZONE, humanDayLabel, localDayKey } from "@/src/core";
import { cn } from "@/lib/utils";

/** The status vocabulary `assessments.status` accepts (segment 13). */
export const ASSESSMENT_STATUS_OPTIONS = ["open", "submitted", "graded", "missing"] as const;

/** Due order, undated last, ties by creation then id — the store's order. */
export function sortAssessments(rows: readonly Assessment[]): Assessment[] {
	return [...rows].sort((a, b) => {
		if (a.dueAt === null && b.dueAt === null) {
			return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
		}
		if (a.dueAt === null) return 1;
		if (b.dueAt === null) return -1;
		return (
			a.dueAt.localeCompare(b.dueAt) ||
			a.createdAt.localeCompare(b.createdAt) ||
			a.id.localeCompare(b.id)
		);
	});
}

/** "Fri 6 Nov" / "No date" — never a raw ISO stamp. */
export function assessmentDueLabel(
	assessment: Assessment,
	now: Date,
	timeZone = VIEW_TIME_ZONE,
): string {
	if (assessment.dueAt === null) return "No date";
	return humanDayLabel(localDayKey(assessment.dueAt, timeZone), localDayKey(now, timeZone));
}

/** A score cell's text → the PATCH body, or null when the text is unusable.
 *  Empty means "ungraded" (`score: null`); "7/10" is accepted as 7. */
export function scorePatch(raw: string): { score: number | null } | null {
	const text = raw.trim();
	if (text === "") return { score: null };
	const first = text.split("/")[0]?.trim() ?? "";
	if (first === "") return null;
	const value = Number(first);
	if (!Number.isFinite(value) || value < 0) return null;
	return { score: value };
}

function weightText(weightPct: number | null): string {
	return weightPct === null ? "—" : `${weightPct}%`;
}

function scoreText(assessment: Assessment): string {
	return assessment.score === null ? "" : String(assessment.score);
}

export interface AssessmentEdit {
	score?: number | null;
	status?: string;
}

export interface AssessmentsTableProps {
	assessments: readonly Assessment[];
	now?: Date;
	timeZone?: string;
	/** One PATCH, sent by the surface; the refetch is the truth. */
	onEdit?: (id: string, patch: AssessmentEdit) => void;
	/** The linked task's drawer (design §8.6): the assessment is never a
	 *  second completion surface. */
	onOpenTask?: (taskId: string) => void;
	/** Complete the linked task; the server flips the assessment status. */
	onCompleteTask?: (taskId: string) => void;
}

function ScoreCell({
	assessment,
	onEdit,
}: {
	assessment: Assessment;
	onEdit?: AssessmentsTableProps["onEdit"];
}) {
	return (
		<span className="flex items-baseline gap-1">
			<input
				data-testid={`assessment-score-${assessment.id}`}
				aria-label={`Score for ${assessment.title}`}
				defaultValue={scoreText(assessment)}
				inputMode="decimal"
				onClick={(event) => event.stopPropagation()}
				onKeyDown={(event) => {
					if (event.key === "Enter") event.currentTarget.blur();
				}}
				onBlur={(event) => {
					const patch = scorePatch(event.currentTarget.value);
					if (patch !== null) onEdit?.(assessment.id, patch);
				}}
				className="w-14 rounded-sm border border-border bg-transparent px-1 py-0.5 text-right font-mono text-[11px] text-foreground"
			/>
			{assessment.maxScore === null ? null : (
				<span className="font-mono text-[10px] text-muted-foreground/60">
					/{assessment.maxScore}
				</span>
			)}
		</span>
	);
}

function StatusCell({
	assessment,
	onEdit,
	onCompleteTask,
}: {
	assessment: Assessment;
	onEdit?: AssessmentsTableProps["onEdit"];
	onCompleteTask?: AssessmentsTableProps["onCompleteTask"];
}) {
	const settled = assessment.status === "graded" || assessment.status === "missing";
	return (
		<span className="flex items-center gap-2">
			<select
				data-testid={`assessment-status-${assessment.id}`}
				aria-label={`Status for ${assessment.title}`}
				defaultValue={assessment.status}
				onClick={(event) => event.stopPropagation()}
				onChange={(event) => onEdit?.(assessment.id, { status: event.target.value })}
				className="lh-input rounded-sm bg-transparent px-1 py-0.5 font-mono text-[11px] text-foreground"
			>
				{ASSESSMENT_STATUS_OPTIONS.map((status) => (
					<option key={status} value={status}>
						{status}
					</option>
				))}
			</select>
			{assessment.taskId === null ? null : (
				<input
					type="checkbox"
					data-testid={`assessment-complete-${assessment.id}`}
					aria-label={`Complete the linked task for ${assessment.title}`}
					checked={
						assessment.status === "submitted" || assessment.status === "graded"
					}
					disabled={settled}
					onClick={(event) => event.stopPropagation()}
					onChange={() => {
						if (assessment.taskId !== null) onCompleteTask?.(assessment.taskId);
					}}
					className="size-3 shrink-0 accent-foreground"
				/>
			)}
		</span>
	);
}

export function AssessmentsTable({
	assessments,
	now = new Date(),
	timeZone = VIEW_TIME_ZONE,
	onEdit,
	onOpenTask,
	onCompleteTask,
}: AssessmentsTableProps) {
	const rows = sortAssessments(assessments);
	if (rows.length === 0) {
		return <p className="px-2 py-6 text-xs text-muted-foreground/60">No assessments yet.</p>;
	}
	const openRow = (assessment: Assessment) => {
		if (assessment.taskId !== null) onOpenTask?.(assessment.taskId);
	};

	return (
		<div data-testid="assessments-table">
			{/* 1280 px: the real table. */}
			<table
				data-testid="assessments-table-desktop"
				className="hidden w-full border-collapse text-left md:table"
			>
				<thead>
					<tr className="border-b border-border/60 text-[10px] uppercase tracking-widest text-muted-foreground/60">
						<th className="py-2 pr-3 font-normal">Due</th>
						<th className="py-2 pr-3 font-normal">Assessment</th>
						<th className="w-16 py-2 pr-3 font-normal">Weight</th>
						<th className="w-24 py-2 pr-3 font-normal">Score</th>
						<th className="w-32 py-2 font-normal">Status</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((assessment) => (
						<tr
							key={assessment.id}
							data-testid="assessment-row"
							data-assessment-id={assessment.id}
							data-status={assessment.status}
							onClick={() => openRow(assessment)}
							className={cn(
								"border-b border-border/40",
								assessment.taskId === null ? undefined : "cursor-pointer hover:bg-accent/40",
							)}
						>
							<td className="py-2 pr-3 font-mono text-[11px] text-muted-foreground">
								{assessmentDueLabel(assessment, now, timeZone)}
							</td>
							<td className="py-2 pr-3">
								<span className="font-prose text-sm text-foreground">{assessment.title}</span>{" "}
								<span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground/60">
									{assessment.kind}
								</span>
							</td>
							<td className="py-2 pr-3 font-mono text-[11px] text-muted-foreground">
								{weightText(assessment.weightPct)}
							</td>
							<td className="py-2 pr-3">
								<ScoreCell assessment={assessment} onEdit={onEdit} />
							</td>
							<td className="py-2">
								<StatusCell
									assessment={assessment}
									onEdit={onEdit}
									onCompleteTask={onCompleteTask}
								/>
							</td>
						</tr>
					))}
				</tbody>
			</table>

			{/* 390 px: stacked rows, the same data, no horizontal squeeze. */}
			<ul data-testid="assessments-table-stacked" className="flex flex-col gap-2 md:hidden">
				{rows.map((assessment) => (
					<li
						key={assessment.id}
						data-testid="assessment-row-mobile"
						data-assessment-id={assessment.id}
						data-status={assessment.status}
						onClick={() => openRow(assessment)}
						className={cn(
							"border-b border-border/40 py-2",
							assessment.taskId === null ? undefined : "cursor-pointer",
						)}
					>
						<div className="flex items-baseline justify-between gap-2">
							<span className="font-prose text-sm text-foreground">{assessment.title}</span>
							<span className="shrink-0 font-mono text-[11px] text-muted-foreground">
								{assessmentDueLabel(assessment, now, timeZone)}
							</span>
						</div>
						<div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] text-muted-foreground">
							<span>{weightText(assessment.weightPct)}</span>
							<ScoreCell assessment={assessment} onEdit={onEdit} />
							<StatusCell
								assessment={assessment}
								onEdit={onEdit}
								onCompleteTask={onCompleteTask}
							/>
						</div>
					</li>
				))}
			</ul>
		</div>
	);
}
