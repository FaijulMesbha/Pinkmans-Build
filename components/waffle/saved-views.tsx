"use client";

/**
 * SAVED VIEWS (segment 10, task 10.3, design §8.4) — a name plus the
 * current filter config, pinned to the sidebar, reorderable and hideable.
 *
 * The filter shape is the pure compiler's (`compileTaskView` /
 * `applyTaskView` in the core view model), so a saved view filters exactly
 * what the list it was created from filtered. The stored `config` is opaque
 * JSON (segment 09's note); `hidden` lives there because the v1 schema has
 * no hidden column — `pinned` keeps its sidebar meaning, `hidden` only
 * withdraws it from the sidebar.
 *
 * The nav block itself is segment 06's file (not this segment's to edit), so
 * the sidebar consumes `visibleSidebarViews` when it is next touched; this
 * module owns the manager, the pure list transforms and the wire bodies.
 */

import { useState } from "react";
import { StarIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { SavedView } from "@/src/core";

/** The filter a view is created from — Today's list/filter state. */
export interface SavedViewFilter {
	projectId: string | null;
	labelIds: string[];
	priorities: number[];
	dueFrom: string | null;
	dueTo: string | null;
	q: string;
	completed?: boolean;
}

/** Only the fields that are set — a config that filters nothing is empty. */
export function savedViewConfig(filter: SavedViewFilter): Record<string, unknown> {
	const config: Record<string, unknown> = {};
	if (filter.projectId !== null) config.projectId = filter.projectId;
	if (filter.labelIds.length > 0) config.labelIds = [...filter.labelIds];
	if (filter.priorities.length > 0) config.priorities = [...filter.priorities];
	if (filter.dueFrom !== null) config.dueFrom = filter.dueFrom;
	if (filter.dueTo !== null) config.dueTo = filter.dueTo;
	if (filter.q.trim() !== "") config.q = filter.q.trim();
	if (filter.completed === true) config.completed = true;
	return config;
}

/** Hidden lives in the opaque config (no schema column for it). */
export function isViewHidden(view: SavedView): boolean {
	return view.config.hidden === true;
}

/** The pinned, visible views in their stored order — the sidebar's list. */
export function visibleSidebarViews(views: readonly SavedView[]): SavedView[] {
	return views
		.filter((view) => view.pinned && !isViewHidden(view))
		.sort((a, b) => (a.sort ?? "").localeCompare(b.sort ?? ""));
}

/** The same view with `hidden` flipped (a config-only patch). */
export function withHidden(view: SavedView, hidden: boolean): SavedView {
	const config: Record<string, unknown> = { ...view.config };
	if (hidden) config.hidden = true;
	else delete config.hidden;
	return { ...view, config };
}

/** The same view with `pinned` flipped. */
export function withPinned(view: SavedView, pinned: boolean): SavedView {
	return { ...view, pinned };
}

/** Move one view immediately before `beforeId` in the local list (null =
 *  to the end). Pure; the store write uses the same `beforeId`. */
export function reorderedViews(
	views: readonly SavedView[],
	id: string,
	beforeId: string | null,
): SavedView[] {
	const moving = views.find((view) => view.id === id);
	if (moving === undefined) return [...views];
	const rest = views.filter((view) => view.id !== id);
	if (beforeId === null) return [...rest, moving];
	const index = rest.findIndex((view) => view.id === beforeId);
	if (index < 0) return [...views];
	return [...rest.slice(0, index), moving, ...rest.slice(index)];
}

// ---------------------------------------------------------------------------
// The wire
// ---------------------------------------------------------------------------

/** Create one pinned task view from the current filter. */
export async function createSavedView(
	name: string,
	filter: SavedViewFilter,
	fetchImpl: typeof fetch = fetch,
): Promise<SavedView | null> {
	const trimmed = name.trim();
	if (trimmed === "") return null;
	try {
		const response = await fetchImpl("/api/waffle/views", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				// Saved views are not offline-queued; the key still makes a
				// double-click idempotent (the global write law).
				"Idempotency-Key": newKey(),
			},
			body: JSON.stringify({
				name: trimmed,
				surface: "tasks",
				config: savedViewConfig(filter),
				pinned: true,
			}),
		});
		if (!response.ok) return null;
		return (await response.json()) as SavedView;
	} catch {
		return null;
	}
}

export interface SavedViewPatch {
	name?: string;
	pinned?: boolean;
	config?: Record<string, unknown>;
	beforeId?: string | null;
}

/** Patch one view (pin, hide, reorder). */
export async function patchSavedView(
	id: string,
	patch: SavedViewPatch,
	fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
	try {
		const response = await fetchImpl(`/api/waffle/views/${encodeURIComponent(id)}`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(patch),
		});
		return response.ok;
	} catch {
		return false;
	}
}

/** A fresh idempotency key — the same mint the capture outbox uses. */
function newKey(): string {
	const cryptoApi = (globalThis as { crypto?: Crypto }).crypto;
	if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === "function") {
		return cryptoApi.randomUUID();
	}
	return `view_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

// ---------------------------------------------------------------------------
// The manager
// ---------------------------------------------------------------------------

export function SavedViews({
	views,
	filter,
	onOpen,
	onCreate,
	onTogglePin,
	onToggleHidden,
	onReorder,
}: {
	views: readonly SavedView[];
	filter: SavedViewFilter;
	onOpen?: (view: SavedView) => void;
	onCreate?: (name: string, filter: SavedViewFilter) => void;
	onTogglePin?: (view: SavedView) => void;
	onToggleHidden?: (view: SavedView) => void;
	/** `beforeId: null` means "to the end". */
	onReorder?: (view: SavedView, beforeId: string | null) => void;
}) {
	const [name, setName] = useState("");

	return (
		<div data-testid="saved-views" className="flex flex-col gap-2">
			<p className="text-xs uppercase tracking-widest text-muted-foreground/60">Saved views</p>
			{views.length === 0 ? (
				<p className="text-xs text-muted-foreground/60">No saved views yet.</p>
			) : (
				<ul className="flex flex-col">
					{views.map((view, index) => (
						<li
							key={view.id}
							data-testid="saved-view-row"
							data-hidden={isViewHidden(view) ? "true" : undefined}
							className={cn(
								"flex min-h-8 items-center gap-1 rounded-sm px-1",
								isViewHidden(view) ? "opacity-50" : "hover:bg-accent/60",
							)}
						>
							<button
								type="button"
								data-testid={`saved-view-open-${view.id}`}
								onClick={() => onOpen?.(view)}
								className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm"
							>
								<span className={view.pinned ? "text-lh-gold" : "text-muted-foreground/30"} aria-label={view.pinned ? "Pinned" : "Not pinned"}>
									<StarIcon className="size-3" />
								</span>
								<span className="truncate">{view.name}</span>
							</button>
							<button
								type="button"
								data-testid={`saved-view-up-${view.id}`}
								aria-label="Move view up"
								disabled={index === 0}
								onClick={() => onReorder?.(view, views[index - 1]?.id ?? null)}
								className="rounded-sm px-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent disabled:opacity-30"
							>
								↑
							</button>
							<button
								type="button"
								data-testid={`saved-view-down-${view.id}`}
								aria-label="Move view down"
								disabled={index === views.length - 1}
								onClick={() => onReorder?.(view, views[index + 2]?.id ?? null)}
								className="rounded-sm px-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent disabled:opacity-30"
							>
								↓
							</button>
							<button
								type="button"
								data-testid={`saved-view-pin-${view.id}`}
								aria-label={view.pinned ? "Unpin view" : "Pin view"}
								onClick={() => onTogglePin?.(view)}
								className="rounded-sm px-1 text-[10px] uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent"
							>
								{view.pinned ? "Unpin" : "Pin"}
							</button>
							<button
								type="button"
								data-testid={`saved-view-hide-${view.id}`}
								aria-label={isViewHidden(view) ? "Show view" : "Hide view"}
								onClick={() => onToggleHidden?.(view)}
								className="rounded-sm px-1 text-[10px] uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent"
							>
								{isViewHidden(view) ? "Show" : "Hide"}
							</button>
						</li>
					))}
				</ul>
			)}

			<form
				data-testid="saved-view-create"
				className="flex items-center gap-1"
				onSubmit={(event) => {
					event.preventDefault();
					const trimmed = name.trim();
					if (trimmed === "") return;
					onCreate?.(trimmed, filter);
					setName("");
				}}
			>
				<input
					data-testid="saved-view-name"
					aria-label="Saved view name"
					placeholder="Save this filter as…"
					value={name}
					onChange={(event) => setName(event.target.value)}
					className="lh-input min-w-0 flex-1 rounded-sm bg-transparent px-1.5 py-1 text-xs text-foreground placeholder:text-muted-foreground/50"
				/>
				<button
					type="submit"
					data-testid="saved-view-create-submit"
					className="rounded-sm border border-border/60 px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					Save view
				</button>
			</form>
		</div>
	);
}

