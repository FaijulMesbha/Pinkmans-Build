"use client";

/**
 * A LIST OF TASK ROWS (segment 10, design §8.4) — flat (NOW, a project's
 * list) or day-grouped (Today's NEXT, the Upcoming list). The list owns the
 * row order it is handed; the view model owns the decisions.
 *
 * 10.3 adds selection: shift-click ranges, ⌘/Ctrl-click toggles, and the
 * bulk bar. The SELECTION arithmetic is the pure module in `selection.ts`;
 * this file only wires it to rows and renders the bar. The bar's writes:
 * reschedule/label go through ONE `/tasks/bulk` call; complete and delete
 * fan out per task because segment 09's bulk route accepts only a TaskPatch
 * (recorded as WAVE:DEVIATION 23 in the segment file).
 */

import { useCallback } from "react";
import { newOutboxKey } from "@/lib/outbox";
import { TaskRowView } from "@/components/waffle/task-row";
import {
	EMPTY_SELECTION,
	applySelectionClick,
	clearSelection,
	rowIds,
	selectedCount,
	type SelectionState,
} from "@/components/waffle/selection";
import {
	VIEW_TIME_ZONE,
	reschedulePatch,
	type DayGroup,
	type Label,
	type RescheduleChoice,
	type Section,
	type TaskRow,
} from "@/src/core";

// ---------------------------------------------------------------------------
// The bulk writes
// ---------------------------------------------------------------------------

/** The one patch a bulk reschedule sends. The route applies ONE patch to
 *  every id, so the choice is normalised to a single instant: an all-day
 *  date for "tomorrow"/"pick a day", 19:00 for "next evening". */
export function bulkReschedulePatch(
	choice: RescheduleChoice,
	now: Date = new Date(),
	timeZone = VIEW_TIME_ZONE,
) {
	return reschedulePatch({ dueAt: null, dueHasTime: false }, choice, now, timeZone);
}

async function postBulk(
	fetchImpl: typeof fetch,
	ids: readonly string[],
	patch: object,
): Promise<boolean> {
	if (ids.length === 0) return false;
	try {
		const response = await fetchImpl("/api/waffle/tasks/bulk", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"Idempotency-Key": newOutboxKey(),
			},
			body: JSON.stringify({ ids: [...ids], patch }),
		});
		return response.ok;
	} catch {
		return false;
	}
}

/** Reschedule many tasks with ONE `/tasks/bulk` call. */
export async function bulkReschedule(
	ids: readonly string[],
	choice: RescheduleChoice,
	fetchImpl: typeof fetch = fetch,
	now: Date = new Date(),
): Promise<boolean> {
	const patch = bulkReschedulePatch(choice, now);
	if (patch === null) return false;
	return postBulk(fetchImpl, ids, patch);
}

/** Set labels on many tasks with ONE `/tasks/bulk` call (replace, per the
 *  store's patch semantics). */
export async function bulkLabel(
	ids: readonly string[],
	labelIds: readonly string[],
	fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
	return postBulk(fetchImpl, ids, { labelIds: [...labelIds] });
}

/** Complete many tasks. Per-task because the bulk route's TaskPatch has no
 *  completion field (segment 09); `Promise.all` keeps it one gesture. */
export async function bulkComplete(
	ids: readonly string[],
	fetchImpl: typeof fetch = fetch,
): Promise<number> {
	const results = await Promise.all(
		ids.map(async (id) => {
			try {
				const response = await fetchImpl(
					`/api/waffle/tasks/${encodeURIComponent(id)}/complete`,
					{
						method: "POST",
						headers: {
							"content-type": "application/json",
							"Idempotency-Key": newOutboxKey(),
						},
						body: JSON.stringify({ completed: true }),
					},
				);
				return response.ok;
			} catch {
				return false;
			}
		}),
	);
	return results.filter(Boolean).length;
}

/** Soft-delete many tasks (per-task `DELETE`; the bulk route cannot). */
export async function bulkDelete(
	ids: readonly string[],
	fetchImpl: typeof fetch = fetch,
): Promise<number> {
	const results = await Promise.all(
		ids.map(async (id) => {
			try {
				const response = await fetchImpl(`/api/waffle/tasks/${encodeURIComponent(id)}`, {
					method: "DELETE",
				});
				return response.ok;
			} catch {
				return false;
			}
		}),
	);
	return results.filter(Boolean).length;
}

/** Move many tasks to one section (per-task move route; the move route is
 *  the only writer of `order_key`). */
export async function bulkMove(
	ids: readonly string[],
	target: { projectId?: string | null; sectionId: string | null },
	fetchImpl: typeof fetch = fetch,
): Promise<number> {
	const results = await Promise.all(
		ids.map(async (id) => {
			try {
				const response = await fetchImpl(
					`/api/waffle/tasks/${encodeURIComponent(id)}/move`,
					{
						method: "POST",
						headers: {
							"content-type": "application/json",
							"Idempotency-Key": newOutboxKey(),
						},
						body: JSON.stringify(target),
					},
				);
				return response.ok;
			} catch {
				return false;
			}
		}),
	);
	return results.filter(Boolean).length;
}

// ---------------------------------------------------------------------------
// The bulk bar
// ---------------------------------------------------------------------------

export interface BulkBarProps {
	count: number;
	labels?: readonly Label[];
	sections?: readonly Section[];
	busy?: boolean;
	onClear?: () => void;
	onComplete?: (ids: string[]) => void;
	onReschedule?: (ids: string[], choice: RescheduleChoice) => void;
	onLabel?: (ids: string[], labelIds: string[]) => void;
	onMove?: (ids: string[], sectionId: string | null) => void;
	onDelete?: (ids: string[]) => void;
	/** The ids the bar acts on (the list passes the selected ones). */
	ids?: readonly string[];
}

export function BulkBar({
	count,
	ids = [],
	labels = [],
	sections = [],
	busy = false,
	onClear,
	onComplete,
	onReschedule,
	onLabel,
	onMove,
	onDelete,
}: BulkBarProps) {
	if (count === 0) return null;
	return (
		<div
			data-testid="bulk-bar"
			className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 border-t border-border/60 bg-background/95 px-2 py-2 text-xs backdrop-blur"
		>
			<span className="font-mono tabular-nums text-muted-foreground">{count} selected</span>
			<button
				type="button"
				data-testid="bulk-complete"
				disabled={busy}
				onClick={() => onComplete?.([...ids])}
				className="rounded-sm border border-border/60 px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
			>
				Complete
			</button>

			<details data-testid="bulk-reschedule" className="relative">
				<summary className="cursor-pointer rounded-sm border border-border/60 px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
					Reschedule
				</summary>
				<div className="absolute bottom-full left-0 mb-1 flex w-[184px] flex-col gap-0.5 rounded-md border border-border bg-popover p-1 shadow-xl">
					<button
						type="button"
						data-testid="bulk-reschedule-tomorrow"
						onClick={() => onReschedule?.([...ids], "tomorrow")}
						className="rounded-sm px-2 py-1 text-left text-xs text-foreground hover:bg-accent"
					>
						Tomorrow
					</button>
					<button
						type="button"
						data-testid="bulk-reschedule-evening"
						onClick={() => onReschedule?.([...ids], "evening")}
						className="rounded-sm px-2 py-1 text-left text-xs text-foreground hover:bg-accent"
					>
						Next evening
					</button>
					<input
						type="date"
						data-testid="bulk-reschedule-day"
						aria-label="Pick a day"
						onChange={(event) => {
							if (event.target.value !== "") {
								onReschedule?.([...ids], { day: event.target.value });
							}
						}}
						className="lh-input mt-0.5 w-full rounded-sm bg-transparent px-2 py-1 font-mono text-xs text-foreground"
					/>
				</div>
			</details>

			<details data-testid="bulk-label">
				<summary className="cursor-pointer rounded-sm border border-border/60 px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
					Label
				</summary>
				<form
					className="mt-1 flex flex-wrap items-center gap-2 rounded-sm border border-border/60 p-1"
					onSubmit={(event) => {
						event.preventDefault();
						const chosen = [...new FormData(event.currentTarget).getAll("label")].filter(
							(value): value is string => typeof value === "string",
						);
						onLabel?.([...ids], chosen);
					}}
				>
					{labels.length === 0 ? (
						<span className="text-[11px] text-muted-foreground/60">No labels yet.</span>
					) : (
						labels.map((label) => (
							<label key={label.id} className="flex items-center gap-1 text-[11px] text-muted-foreground">
								<input type="checkbox" name="label" value={label.id} className="size-3 accent-lh-gold" />
								{label.name}
							</label>
						))
					)}
					<button
						type="submit"
						data-testid="bulk-label-apply"
						className="rounded-sm border border-border/60 px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
					>
						Apply
					</button>
				</form>
			</details>

			<form
				data-testid="bulk-move"
				className="flex items-center gap-1"
				onSubmit={(event) => {
					event.preventDefault();
					const raw = new FormData(event.currentTarget).get("section");
					onMove?.([...ids], typeof raw === "string" && raw !== "" ? raw : null);
				}}
			>
				<select
					name="section"
					aria-label="Move to section"
					className="lh-input rounded-sm bg-transparent px-1 py-0.5 text-[11px] text-foreground"
				>
					<option value="">No section</option>
					{sections.map((section) => (
						<option key={section.id} value={section.id}>
							{section.name}
						</option>
					))}
				</select>
				<button
					type="submit"
					data-testid="bulk-move-apply"
					className="rounded-sm border border-border/60 px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					Move
				</button>
			</form>

			<button
				type="button"
				data-testid="bulk-delete"
				disabled={busy}
				onClick={() => onDelete?.([...ids])}
				className="rounded-sm border border-border/60 px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-red-400 disabled:opacity-40"
			>
				Delete
			</button>
			<button
				type="button"
				data-testid="bulk-clear"
				onClick={() => onClear?.()}
				className="ml-auto rounded-sm px-1.5 py-0.5 text-[11px] text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground"
			>
				Clear
			</button>
		</div>
	);
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

export interface TaskListProps {
	rows?: readonly TaskRow[];
	groups?: readonly DayGroup[];
	empty?: React.ReactNode;
	activeId?: string | null;
	selection?: SelectionState;
	onSelectionChange?: (state: SelectionState) => void;
	onOpen?: (row: TaskRow) => void;
	onComplete?: (row: TaskRow) => void;
	onReschedule?: (row: TaskRow, choice: RescheduleChoice) => void;
}

function EmptyList({ children }: { children?: React.ReactNode }) {
	return <p className="px-2 py-2 text-xs text-muted-foreground/60">{children ?? "Nothing here."}</p>;
}

export function TaskList({
	rows = [],
	groups,
	empty,
	activeId = null,
	selection = EMPTY_SELECTION,
	onSelectionChange,
	onOpen,
	onComplete,
	onReschedule,
}: TaskListProps) {
	const allIds =
		groups === undefined ? rowIds(rows) : groups.flatMap((group) => rowIds(group.tasks));

	const click = useCallback(
		(row: TaskRow, modifiers: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
			if (onSelectionChange === undefined) return;
			onSelectionChange(applySelectionClick(selection, row.task.id, allIds, modifiers));
		},
		[allIds, onSelectionChange, selection],
	);

	const renderRow = (row: TaskRow, showDay: boolean) => (
		<TaskRowView
			key={row.task.id}
			row={row}
			active={activeId === row.task.id}
			selected={selection.ids.includes(row.task.id)}
			showDay={showDay}
			onOpen={onOpen}
			onComplete={onComplete}
			onReschedule={onReschedule}
			onSelect={onSelectionChange === undefined ? undefined : click}
		/>
	);

	if (groups !== undefined) {
		if (groups.length === 0) return <EmptyList>{empty}</EmptyList>;
		return (
			<div data-testid="task-list" className="flex flex-col gap-4">
				{groups.map((group) => (
					<section key={group.key} data-testid="task-day" data-day={group.key}>
						<h3 className="mb-1 px-2 text-xs uppercase tracking-widest text-muted-foreground/70">
							{group.label}
						</h3>
						<div className="flex flex-col">
							{group.tasks.map((row) => renderRow(row, false))}
						</div>
					</section>
				))}
			</div>
		);
	}

	if (rows.length === 0) return <EmptyList>{empty}</EmptyList>;
	return (
		<div data-testid="task-list" className="flex flex-col">
			{rows.map((row) => renderRow(row, true))}
		</div>
	);
}
