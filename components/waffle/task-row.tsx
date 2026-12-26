"use client";

/**
 * ONE TASK LINE (segment 10, design §8.3, §12.3) — the row every list
 * shares: checkbox, priority dot (6 px, the one place the P1–P4 scale may
 * appear besides the 3 px rail), project colour rail (3 px), title, labels,
 * the mono due stamp, and — only on an overdue row — the quiet Reschedule
 * affordance.
 *
 * Presentational by law: the caller owns the data and the actions. The
 * reschedule menu is a native `<details>` so it is keyboard-operable without
 * JavaScript (Tab is dead app-wide, owner 2026-09-17, so a custom popover
 * would be unreachable).
 *
 * The tone is design §8.3's: an overdue row says "Overdue" in the mono
 * register and offers a next step; there is no red count, no scolding.
 *
 * BIDI (segment 22, L3): the title carries `dir="auto"` and its Latin runs
 * are isolated by `BidiText`; the mono `Overdue · 17:00` stamp is a `<bdi>`
 * because digits and a middle dot are neutral runs that an RTL line would
 * otherwise move. Labels are user text, so they get `dir="auto"` too.
 */

import { CheckIcon } from "lucide-react";
import { BidiText } from "@/components/waffle/entry-drawer";
import { cn } from "@/lib/utils";
import type { RescheduleChoice, TaskRow } from "@/src/core";

/** The priority scale as the 6 px dot (design §12.2 — nothing larger). */
const PRIORITY_DOT: Record<1 | 2 | 3 | 4, string> = {
	1: "bg-p1",
	2: "bg-p2",
	3: "bg-p3",
	4: "bg-p4",
};

const PRIORITY_LABEL: Record<1 | 2 | 3 | 4, string> = {
	1: "P1",
	2: "P2",
	3: "P3",
	4: "P4",
};

export interface TaskRowViewProps {
	row: TaskRow;
	/** Highlight (multi-select, 10.3). */
	selected?: boolean;
	/** The keyboard's current row (E / Space / ⌫ act on it, 10.4). */
	active?: boolean;
	/** Show the day label (false inside a NEXT day group, whose heading owns it). */
	showDay?: boolean;
	onOpen?: (row: TaskRow) => void;
	onComplete?: (row: TaskRow) => void;
	onReschedule?: (row: TaskRow, choice: RescheduleChoice) => void;
	/** 10.3 selection semantics: shift = range, mod = toggle. */
	onSelect?: (row: TaskRow, event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => void;
}

export function TaskRowView({
	row,
	selected = false,
	active = false,
	showDay = true,
	onOpen,
	onComplete,
	onReschedule,
	onSelect,
}: TaskRowViewProps) {
	const { task, project, labels } = row;
	const stamp = showDay
		? [row.overdue ? "Overdue" : row.dayLabel, row.timeLabel].filter(Boolean).join(" · ")
		: (row.timeLabel ?? "");
	const railColour = project?.color ?? null;

	return (
		<div
			data-testid="task-row"
			data-task-id={task.id}
			data-overdue={row.overdue ? "true" : undefined}
			data-selected={selected ? "true" : undefined}
			data-active={active ? "true" : undefined}
			className={cn(
				"group flex min-h-9 items-center gap-2 border-l-[3px] py-2 pl-2 pr-2 transition-colors",
				selected || active ? "bg-accent" : "hover:bg-accent/60",
			)}
			style={railColour === null ? undefined : { borderLeftColor: railColour }}
			onClick={(event) => {
				onSelect?.(row, {
					shiftKey: event.shiftKey,
					metaKey: event.metaKey,
					ctrlKey: event.ctrlKey,
				});
			}}
		>
			<input
				type="checkbox"
				data-testid="task-row-checkbox"
				aria-label={`Complete ${task.title}`}
				checked={task.completedAt !== null}
				disabled={task.uncompletable}
				onChange={() => onComplete?.(row)}
				onClick={(event) => event.stopPropagation()}
				className="size-3 shrink-0 accent-lh-gold"
			/>
			<span
				role="img"
				aria-label={PRIORITY_LABEL[task.priority]}
				title={PRIORITY_LABEL[task.priority]}
				data-testid="task-row-priority"
				className={cn("size-1.5 shrink-0 rounded-full", PRIORITY_DOT[task.priority])}
			/>
			<button
				type="button"
				data-testid="task-row-open"
				onClick={() => onOpen?.(row)}
				className="min-w-0 flex-1 text-left"
			>
				<span className="block truncate text-base text-foreground" data-testid="task-row-title" dir="auto">
					<BidiText text={task.title} />
				</span>
				{labels.length > 0 ? (
					<span className="mt-0.5 flex flex-wrap gap-1" data-testid="task-row-labels">
						{labels.slice(0, 3).map((label) => (
							<span
								key={label.id}
								dir="auto"
								className="rounded-sm border border-border/60 px-1 text-[11px] uppercase tracking-wider text-muted-foreground/70"
							>
								<BidiText text={label.name} />
							</span>
						))}
					</span>
				) : null}
			</button>
			{stamp !== "" ? (
				<bdi
					data-testid="task-row-due"
					className={cn(
						"shrink-0 font-mono text-xs tabular-nums",
						row.overdue ? "text-muted-foreground" : "text-muted-foreground/70",
					)}
				>
					{stamp}
				</bdi>
			) : null}
			{row.overdue && onReschedule !== undefined ? (
				<details data-testid="task-reschedule" className="relative shrink-0">
					<summary className="cursor-pointer list-none rounded-sm border border-border/60 px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
						Reschedule
					</summary>
					<span className="absolute right-0 top-full z-20 mt-1 flex w-[184px] flex-col gap-0.5 rounded-md border border-border bg-popover p-1 shadow-xl">
						<button
							type="button"
							data-testid="task-reschedule-tomorrow"
							onClick={() => onReschedule(row, "tomorrow")}
							className="rounded-sm px-2 py-1 text-left text-xs text-foreground hover:bg-accent"
						>
							Tomorrow
						</button>
						<button
							type="button"
							data-testid="task-reschedule-evening"
							onClick={() => onReschedule(row, "evening")}
							className="rounded-sm px-2 py-1 text-left text-xs text-foreground hover:bg-accent"
						>
							Next evening
						</button>
						<input
							type="date"
							data-testid="task-reschedule-day"
							aria-label="Pick a day"
							onChange={(event) => {
								if (event.target.value !== "") onReschedule(row, { day: event.target.value });
							}}
							className="lh-input mt-0.5 w-full rounded-sm bg-transparent px-2 py-1 font-mono text-xs text-foreground"
						/>
					</span>
				</details>
			) : null}
			{task.completedAt !== null ? (
				<CheckIcon data-testid="task-row-done" aria-label="Completed" className="size-3 shrink-0 text-muted-foreground/60" />
			) : null}
		</div>
	);
}
