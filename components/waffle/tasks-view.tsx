/**
 * THE TASKS PAGE'S PRESENTATION (mounted 2026-11-01; board mounted in
 * segment 26.2).
 *
 * Pure, by the project's component-test convention: `app/tasks/page.tsx`
 * owns the fetch, the drawer and the saved-view writes; this file owns the
 * markup so the SSR test can pin it. List is segment 10's `TaskList` — the
 * same rows Today renders; Board is segment 10's `BoardView` with the
 * page's fetched sections and its own drag/move contract.
 */
import { BoardView } from "@/components/waffle/board-view";
import { TaskList } from "@/components/waffle/task-list";
import { cn } from "@/lib/utils";
import type { Label, Project, Section, TaskRow, ViewTask } from "@/src/core";

/** The two mounted views. List stays the resting state. */
export type TasksViewMode = "list" | "board";

export interface TasksViewProps {
	/** Every OPEN task, already ranked by `buildTaskRows`. */
	rows: readonly TaskRow[];
	openCount: number;
	doneCount?: number;
	activeId?: string | null;
	onOpen?: (row: TaskRow) => void;
	onComplete?: (row: TaskRow) => void;
	/** List is the default; Board is the same page with columns. */
	mode?: TasksViewMode;
	onModeChange?: (mode: TasksViewMode) => void;
	/** The board's inputs — the page already fetches these. */
	tasks?: readonly ViewTask[];
	sections?: readonly Section[];
	projects?: readonly Project[];
	labels?: readonly Label[];
	now?: Date;
	/** Resolve true when the store accepted the move; false rolls back. */
	onMove?: (taskId: string, section: Section | null) => Promise<boolean> | boolean;
}

export function TasksView({
	rows,
	openCount,
	doneCount = 0,
	activeId = null,
	onOpen,
	onComplete,
	mode = "list",
	onModeChange,
	tasks = [],
	sections = [],
	projects = [],
	labels = [],
	now,
	onMove,
}: TasksViewProps) {
	return (
		<div
			data-testid="tasks"
			className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pb-10 pt-6 sm:px-6"
		>
			<header className="flex items-baseline justify-between gap-2 px-2">
				<h1 className="font-title text-2xl tracking-tight">Tasks</h1>
				<div className="flex items-baseline gap-3">
					<span data-testid="tasks-count" className="font-mono text-xs text-muted-foreground">
						{openCount} open · {doneCount} done
					</span>
					<div
						role="group"
						aria-label="View"
						data-testid="tasks-view-toggle"
						className="flex items-center gap-0.5"
					>
						{(["list", "board"] as const).map((candidate) => (
							<button
								key={candidate}
								type="button"
								data-testid={`tasks-view-${candidate}`}
								aria-pressed={mode === candidate}
								onClick={() => onModeChange?.(candidate)}
								className={cn(
									"rounded-sm border px-1.5 py-0.5 text-[11px] uppercase tracking-wider transition-colors",
									mode === candidate
										? "border-border bg-accent text-foreground"
										: "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
								)}
							>
								{candidate === "list" ? "List" : "Board"}
							</button>
						))}
					</div>
				</div>
			</header>
			{mode === "board" ? (
				<BoardView
					tasks={tasks}
					sections={sections}
					projects={projects}
					labels={labels}
					now={now}
					onOpen={onOpen}
					onComplete={onComplete}
					onMove={onMove}
				/>
			) : (
				<TaskList
					rows={rows}
					activeId={activeId}
					onOpen={onOpen}
					onComplete={onComplete}
					empty="Nothing open. Capture something and it lands here."
				/>
			)}
		</div>
	);
}
