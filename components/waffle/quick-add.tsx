"use client";

/**
 * QUICK ADD (segment 10, design §8.4) — `Q`, the gold +, and the Task chip
 * are ONE box, not a second input to learn. This module is deliberately
 * thin: it reuses the segment 06 capture dialog with the Task chip
 * preselected (`capture` is the kind whose chip reads "Task") and the
 * registry's own window event. No second parser, no second save path, no
 * second undo.
 *
 * `QuickAddBody` exists for the SSR pins (the portal-based dialog renders
 * nothing on the server); `QuickAddDialog` is the mounted overlay.
 */

import {
	CaptureDialog,
	CaptureDialogBody,
	WAFFLE_KBD_QUICK_CAPTURE_EVENT,
} from "@/components/waffle/capture-dialog";
import type { EntryKind } from "@/src/core";

/** The Task chip's entry kind (design §8.1 step 4: one box, two rows). */
export const QUICK_ADD_CHIP: EntryKind = "capture";

/** The window event the keyboard registry dispatches for `Q`. */
export function quickAddEventName(): string {
	return WAFFLE_KBD_QUICK_CAPTURE_EVENT;
}

/** Ask the mounted capture provider to open with the Task chip on. */
export function requestQuickAdd(): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(quickAddEventName()));
}

/** The dialog body, for a surface that wants to mount quick add inline. */
export function QuickAddBody({
	now,
	onClose,
}: {
	now?: Date;
	onClose?: () => void;
}) {
	return <CaptureDialogBody chip={QUICK_ADD_CHIP} now={now} onClose={onClose} />;
}

/** The overlay form, same box as capture, Task preselected. */
export function QuickAddDialog({
	open,
	onClose,
}: {
	open: boolean;
	onClose: () => void;
}) {
	return open ? <CaptureDialog chip={QUICK_ADD_CHIP} onClose={onClose} /> : null;
}
