"use client";

/**
 * THE BOARD (segment 10, task 10.3, design §8.4, §12.3) — Kanban by section
 * for the selected project. Columns ARE the project's sections (plus the
 * maybe column "No section"); cards are the same task rows every other list
 * renders.
 *
 * DRAG IS POINTER EVENTS, no library (design: "no new library"): a card
 * captures the pointer, tracks the grab point, and on release asks the pure
 * `columnAtPoint` which column rect contains it. The move is OPTIMISTIC —
 * the card changes column at release — and a rejected store call puts it
 * back (the surface's `onMove` resolves false). ONE move request per drop.
 *
 * Presentational: the caller owns tasks, sections and the write. The board
 * does not fetch, sort or filter.
 */

import { useCallback, useRef, useState } from "react";
import { newOutboxKey } from "@/lib/outbox";
import { TaskRowView } from "@/components/waffle/task-row";
import {
	buildTaskRows,
	compareRows,
	type Label,
	type Project,
	type Section,
	type TaskRow,
	type ViewTask,
} from "@/src/core";

/** One board column: a section, or the "No section" bucket. */
export interface BoardColumn {
	/** The section id, or "" for the unsectioned bucket. */
	id: string;
	label: string;
	section: Section | null;
	rows: TaskRow[];
}

export interface BoardOptions {
	now?: Date;
	timeZone?: string;
	projects?: readonly Project[];
	labels?: readonly Label[];
}

/** Group the project's rows into its sections, in section order; the
 *  unsectioned bucket comes last and only when it has cards. Pure. */
export function boardColumns(
	tasks: readonly ViewTask[],
	sections: readonly Section[],
	options: BoardOptions = {},
): BoardColumn[] {
	const rows = buildTaskRows(tasks, options);
	const columns: BoardColumn[] = sections.map((section) => ({
		id: section.id,
		label: section.name,
		section,
		rows: [],
	}));
	const leftovers: BoardColumn = { id: "", label: "No section", section: null, rows: [] };
	for (const row of rows) {
		const column = columns.find((candidate) => candidate.section?.id === row.task.sectionId);
		if (column === undefined) leftovers.rows.push(row);
		else column.rows.push(row);
	}
	for (const column of columns) column.rows.sort(compareRows);
	if (leftovers.rows.length > 0) {
		leftovers.rows.sort(compareRows);
		columns.push(leftovers);
	}
	return columns;
}

/** The optimistic patch one drop applies (the board's local truth until the
 *  store answers). Pure. */
export function applySectionMoves(
	tasks: readonly ViewTask[],
	patches: Readonly<Record<string, string | null>>,
): ViewTask[] {
	return tasks.map((task) => {
		if (!Object.hasOwn(patches, task.id)) return task;
		const sectionId = patches[task.id] ?? null;
		return { ...task, sectionId };
	});
}

/** A column's screen rect, as the drop test sees it. */
export interface ColumnRect {
	id: string;
	left: number;
	top: number;
	right: number;
	bottom: number;
}

/**
 * THE TOUCH PATH (segment 27.1). A mouse drags a card after 4 px; a finger
 * gets no such accident — touching a card must still scroll the column. So
 * on touch the drag arms only after a long press (350 ms, the platform
 * convention), and a plain tap falls through to the card's own button
 * (which opens the task drawer). Pure, so the rule is pinned without a DOM.
 */
export const BOARD_LONG_PRESS_MS = 350;

export function longPressArms(pointerType: string, heldMs: number): boolean {
	return pointerType !== "mouse" && heldMs >= BOARD_LONG_PRESS_MS;
}

/** Which column contains the point? Pure so the drop rule is testable
 *  without a DOM. Null outside every column (the drop is then a no-op). */
export function columnAtPoint(rects: readonly ColumnRect[], x: number, y: number): string | null {
	for (const rect of rects) {
		if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return rect.id;
	}
	return null;
}

/** The one move request a drop makes (design §13 move route). Returns the
 *  store's answer so the caller can roll the card back. */
export async function moveTaskOnBoard(
	taskId: string,
	target: { projectId?: string | null; sectionId?: string | null; beforeId?: string | null },
	fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
	try {
		const response = await fetchImpl(`/api/waffle/tasks/${encodeURIComponent(taskId)}/move`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"Idempotency-Key": newOutboxKey(),
			},
			body: JSON.stringify(target),
		});
		return response.ok;
	} catch {
		return false;
	}
}

export interface BoardViewProps {
	tasks: readonly ViewTask[];
	sections: readonly Section[];
	projects?: readonly Project[];
	labels?: readonly Label[];
	now?: Date;
	onOpen?: (row: TaskRow) => void;
	onComplete?: (row: TaskRow) => void;
	/** Resolve true when the store accepted the move; false rolls back. */
	onMove?: (taskId: string, section: Section | null) => Promise<boolean> | boolean;
}

export function BoardView({
	tasks,
	sections,
	projects = [],
	labels = [],
	now,
	onOpen,
	onComplete,
	onMove,
}: BoardViewProps) {
	const [patches, setPatches] = useState<Record<string, string | null>>({});
	const [dragId, setDragId] = useState<string | null>(null);
	const startRef = useRef<{
		id: string;
		x: number;
		y: number;
		moved: boolean;
		/** The pointer may drag (mouse immediately; touch after the hold). */
		armed: boolean;
		pointerType: string;
		timer: ReturnType<typeof setTimeout> | null;
	} | null>(null);
	const columnRefs = useRef(new Map<string, HTMLElement>());

	const clearStart = useCallback(() => {
		const start = startRef.current;
		if (start?.timer !== null && start?.timer !== undefined) clearTimeout(start.timer);
		startRef.current = null;
		setDragId(null);
	}, []);

	const patched = applySectionMoves(tasks, patches);
	const columns = boardColumns(patched, sections, { now, projects, labels });

	const drop = useCallback(
		async (taskId: string, section: Section | null) => {
			if (onMove === undefined) return;
			setPatches((current) => ({ ...current, [taskId]: section?.id ?? null }));
			let accepted = false;
			try {
				accepted = await onMove(taskId, section);
			} catch {
				accepted = false;
			}
			if (!accepted) {
				// Roll back: the store refused (offline, a validation) and the
				// card returns to the column it came from.
				setPatches((current) => {
					const next = { ...current };
					delete next[taskId];
					return next;
				});
			}
		},
		[onMove],
	);

	const endDrag = useCallback(
		(event: React.PointerEvent<HTMLDivElement>) => {
			const start = startRef.current;
			clearStart();
			if (start === null || !start.armed || !start.moved || onMove === undefined) return;
			const rects: ColumnRect[] = [];
			for (const [id, element] of columnRefs.current) {
				const rect = element.getBoundingClientRect();
				rects.push({ id, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
			}
			const columnId = columnAtPoint(rects, event.clientX, event.clientY);
			if (columnId === null) return;
			const section = sections.find((candidate) => candidate.id === columnId) ?? null;
			void drop(start.id, section);
		},
		[clearStart, drop, onMove, sections],
	);

	return (
		<div
			data-testid="board"
			className="flex min-w-0 max-w-full flex-col gap-3 sm:flex-row sm:items-start sm:overflow-x-auto sm:overscroll-x-contain sm:pb-2"
		>
			{columns.map((column) => (
				<section
					key={column.id === "" ? "none" : column.id}
					ref={(element) => {
						if (element === null) columnRefs.current.delete(column.id);
						else columnRefs.current.set(column.id, element);
					}}
					data-testid="board-column"
					data-section-id={column.id}
					data-board-column={column.id}
					className="flex w-full shrink-0 flex-col rounded-md border border-border/60 bg-card/30 sm:w-64"
				>
					<div className="flex items-baseline gap-2 border-b border-border/60 px-2 py-1.5">
						<span className="text-xs uppercase tracking-widest text-muted-foreground/70">
							{column.label}
						</span>
						<span className="ml-auto font-mono text-[11px] tabular-nums text-muted-foreground/50">
							{column.rows.length}
						</span>
					</div>
					<div className="flex min-h-12 flex-col">
						{column.rows.length === 0 ? (
							<p className="px-2 py-2 text-[11px] text-muted-foreground/50">Empty.</p>
						) : (
							column.rows.map((row) => (
								<div
									key={row.task.id}
									data-board-card={row.task.id}
									data-dragging={dragId === row.task.id ? "true" : undefined}
									/* The touch path (27.1): a mouse drags after 4 px; a
									   finger must HOLD for BOARD_LONG_PRESS_MS before the
									   drag arms, so a touch can still scroll the column.
									   `pan-y` keeps vertical scrolling; the board's own
									   axis is horizontal. */
									data-long-press={BOARD_LONG_PRESS_MS}
									className="touch-pan-y select-none"
									onPointerDown={(event) => {
										if (event.pointerType === "mouse" && event.button !== 0) return;
										const touch = event.pointerType !== "mouse";
										const start = {
											id: row.task.id,
											x: event.clientX,
											y: event.clientY,
											moved: false,
											armed: !touch,
											pointerType: event.pointerType,
											timer: null as ReturnType<typeof setTimeout> | null,
										};
										if (touch) {
											start.timer = setTimeout(() => {
												if (startRef.current !== start) return;
												start.armed = true;
												setDragId(start.id);
											}, BOARD_LONG_PRESS_MS);
										}
										startRef.current = start;
										event.currentTarget.setPointerCapture?.(event.pointerId);
									}}
									onPointerMove={(event) => {
										const start = startRef.current;
										if (start === null) return;
										if (start.moved) return;
										const distance = Math.hypot(event.clientX - start.x, event.clientY - start.y);
										if (distance < 4) return;
										if (!start.armed) {
											// A finger that moves before the hold completes is
											// scrolling or tapping, not dragging: release.
											clearStart();
											return;
										}
										start.moved = true;
										setDragId(start.id);
									}}
									onPointerUp={endDrag}
									onPointerCancel={clearStart}
								>
									<TaskRowView
										row={row}
										onOpen={onOpen}
										onComplete={onComplete}
									/>
								</div>
							))
						)}
					</div>
				</section>
			))}
		</div>
	);
}
