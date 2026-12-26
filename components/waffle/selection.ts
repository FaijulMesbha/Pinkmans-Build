/**
 * TASK SELECTION (segment 10, task 10.3, design §8.4 "multi-select for bulk
 * move, reschedule, label, complete, delete").
 *
 * Pure: the list of row ids in the current order and the selection state go
 * in, a new state comes out. Shift-click extends from the anchor through the
 * clicked row; ⌘/Ctrl-click toggles one row; a plain click starts over. The
 * bulk bar renders from `selectedCount` and the request builders in
 * task-list.tsx.
 *
 * No DOM, no React — the task list owns the click events and passes them
 * here, so the range arithmetic is pinned by tests rather than by a browser.
 */

export interface SelectionState {
	/** Selected task ids, in the order they were selected. */
	ids: string[];
	/** The row a shift-click ranges from. */
	anchorId: string | null;
}

export interface SelectionModifiers {
	shiftKey?: boolean;
	metaKey?: boolean;
	ctrlKey?: boolean;
}

export const EMPTY_SELECTION: SelectionState = { ids: [], anchorId: null };

function without(ids: readonly string[], id: string): string[] {
	return ids.filter((row) => row !== id);
}

/** Select exactly one row (a plain click). */
export function selectSingle(id: string): SelectionState {
	return { ids: [id], anchorId: id };
}

/** Drop the whole selection. */
export function clearSelection(): SelectionState {
	return EMPTY_SELECTION;
}

/** Toggle one row, keeping the others (⌘/Ctrl-click). */
export function toggleSelection(state: SelectionState, id: string): SelectionState {
	if (state.ids.includes(id)) {
		return { ids: without(state.ids, id), anchorId: state.anchorId };
	}
	return { ids: [...state.ids, id], anchorId: id };
}

/** The inclusive range between the anchor and the clicked row, in the
 *  list's own order. Pure — `rowIds` is the order on screen. */
export function rangeSelection(
	state: SelectionState,
	id: string,
	rowIds: readonly string[],
): SelectionState {
	const anchor = state.anchorId;
	if (anchor === null || !rowIds.includes(anchor) || !rowIds.includes(id)) {
		return selectSingle(id);
	}
	const from = rowIds.indexOf(anchor);
	const to = rowIds.indexOf(id);
	const [start, end] = from <= to ? [from, to] : [to, from];
	return { ids: rowIds.slice(start, end + 1), anchorId: anchor };
}

/** Apply one click with its modifiers — the list's only selection entry. */
export function applySelectionClick(
	state: SelectionState,
	id: string,
	rowIds: readonly string[],
	modifiers: SelectionModifiers = {},
): SelectionState {
	if (modifiers.shiftKey === true) return rangeSelection(state, id, rowIds);
	if (modifiers.metaKey === true || modifiers.ctrlKey === true) return toggleSelection(state, id);
	return selectSingle(id);
}

export function isSelected(state: SelectionState, id: string): boolean {
	return state.ids.includes(id);
}

export function selectedCount(state: SelectionState): number {
	return state.ids.length;
}

/** The selected rows, in the list's order (the bulk bar's input). */
export function selectedRows<T extends { task: { id: string } }>(
	state: SelectionState,
	rows: readonly T[],
): T[] {
	const selected = new Set(state.ids);
	return rows.filter((row) => selected.has(row.task.id));
}

/** The row ids on screen, in order — what a shift-range needs. */
export function rowIds(rows: readonly { task: { id: string } }[]): string[] {
	return rows.map((row) => row.task.id);
}
