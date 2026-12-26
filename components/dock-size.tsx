/**
 * The question card's resize geometry (owner round 2026-11-11): the dock
 * shell can be dragged by its edges and corners, the size persists per
 * device, and it always stays inside the screen.
 */

export const DOCK_SIZE_KEY = "lh:dock-size.v1";
const MIN_W = 20 * 16;
// Short enough for a split-screen phone (the natural content already exceeds it).
const MIN_H = 12 * 16;
const MAX_W = 72 * 16;

/** Width of one px-4 gutter (the DOCK wrapper) — the slot a custom width claims. */
const GUTTER = 16;
/** A little past the screen clamp, so the shell can sit flush between the gutters. */
const SLACK = 2 * GUTTER;

export type DockSize = { w: number; h: number };

/** The shell width the learner gets after a drag: everything between the two gutters. */
export function clampDockSize(w: number, h: number): DockSize {
	const vw = typeof window === "undefined" ? Infinity : window.innerWidth;
	const vh = typeof window === "undefined" ? Infinity : window.innerHeight;
	const maxW = Math.max(Math.min(vw - SLACK, MAX_W), MIN_W);
	const maxH = Math.max(vh - 8 * 16, MIN_H);
	return { w: Math.round(Math.min(Math.max(w, MIN_W), maxW)), h: Math.round(Math.min(Math.max(h, MIN_H), maxH)) };
}

/** Post-mount read (no SSR touch). Corrupt or absent → null (auto size). */
export function readDockSize(): DockSize | null {
	try {
		const raw = window.localStorage.getItem(DOCK_SIZE_KEY);
		if (!raw) return null;
		const v = JSON.parse(raw) as { w?: unknown; h?: unknown };
		if (typeof v?.w !== "number" || typeof v?.h !== "number" || !Number.isFinite(v.w) || !Number.isFinite(v.h)) return null;
		return clampDockSize(v.w, v.h);
	} catch {
		return null;
	}
}

export function saveDockSize(size: DockSize | null): void {
	try {
		if (size) window.localStorage.setItem(DOCK_SIZE_KEY, JSON.stringify(size));
		else window.localStorage.removeItem(DOCK_SIZE_KEY);
	} catch {
		// private mode / quota — the size just doesn't persist
	}
}

/**
 * The transparent resize zones on the card's border (the handles are
 * aria-hidden decoration): four corners on the rounded corners (14px) and
 * four 8px edge strips that leave option rows clickable all but a hair from
 * the border. Rendered only for an expanded QUESTION card.
 */
export const DOCK_HANDLES: readonly { dir: string; className: string }[] = [
	{ dir: "nw", className: "left-0 top-0 size-3.5 rounded-tl-2xl cursor-nwse-resize" },
	{ dir: "ne", className: "right-0 top-0 size-3.5 rounded-tr-2xl cursor-nesw-resize" },
	{ dir: "sw", className: "bottom-0 left-0 size-3.5 rounded-bl-2xl cursor-nesw-resize" },
	{ dir: "se", className: "bottom-0 right-0 size-3.5 rounded-br-2xl cursor-nwse-resize" },
	{ dir: "n", className: "inset-x-3.5 top-0 h-2 cursor-ns-resize" },
	{ dir: "s", className: "inset-x-3.5 bottom-0 h-2 cursor-ns-resize" },
	{ dir: "w", className: "inset-y-3.5 left-0 w-2 cursor-ew-resize" },
	{ dir: "e", className: "inset-y-3.5 right-0 w-2 cursor-ew-resize" },
];

/** The shell's resize handles; invisible, but real hit zones (touch-action: none). */
export function DockResizeHandles({ classNameOf, onPointerDown, onPointerMove, onPointerUp }: {
	classNameOf: (h: (typeof DOCK_HANDLES)[number]) => string;
	onPointerDown: (e: React.PointerEvent<HTMLDivElement>, dir: string) => void;
	onPointerMove: (e: React.PointerEvent<HTMLDivElement>, dir: string) => void;
	onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
}) {
	return (
		<>
			{DOCK_HANDLES.map((h) => (
				<div
					key={h.dir}
					aria-hidden
					data-testid="dock-resize-handle"
					data-dir={h.dir}
					className={classNameOf(h)}
					onPointerDown={(e) => onPointerDown(e, h.dir)}
					onPointerMove={(e) => onPointerMove(e, h.dir)}
					onPointerUp={onPointerUp}
					onPointerCancel={onPointerUp}
				/>
			))}
		</>
	);
}
