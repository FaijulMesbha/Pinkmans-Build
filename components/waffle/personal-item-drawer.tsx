"use client";

/**
 * THE PERSONAL ITEM DRAWER (2026-11-05) — one tracked thing's fields and its
 * check-in history. Same sheet language as `task-drawer.tsx`: a fixed right
 * sheet (full width on a phone, 420 px from `sm`), mono chrome, and 44 px
 * targets under `pointer-coarse`.
 *
 * Presentational by law: `PersonalSurface` owns every fetch. The drawer only
 * turns its local draft into a patch (`draftPatch`) and hands it back; it
 * resets on the item's identity, never on a refetch, so an in-flight refresh
 * cannot wipe the words being typed.
 *
 * There is no red, no streak and no scolding here — Archive and Delete are
 * quiet actions, and Delete asks once inline (two-step) instead of a native
 * `window.confirm`.
 */

import { useCallback, useEffect, useState } from "react";
import { XIcon } from "lucide-react";
import {
	VIEW_TIME_ZONE,
	type PersonalEvent,
	type PersonalItem,
	type PersonalKind,
} from "@/src/core";

/** The writable fields `PATCH /api/waffle/personal/items/:id` accepts. */
export interface PersonalItemDraftPatch {
	name?: string;
	note?: string;
	kind?: PersonalKind;
	intervalDays?: number | null;
	remind?: boolean;
	remindHour?: number;
}

interface PersonalDraft {
	name: string;
	note: string;
	kind: PersonalKind;
	intervalValue: string;
	intervalUnit: "days" | "weeks";
	remind: boolean;
	remindHour: string;
}

const HOURS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));

/** `14` renders as "2 weeks", `10` as "10 days" — the nicer unit wins. */
function intervalFields(days: number | null): { value: string; unit: "days" | "weeks" } {
	if (days === null) return { value: "7", unit: "days" };
	if (days % 7 === 0) return { value: String(days / 7), unit: "weeks" };
	return { value: String(days), unit: "days" };
}

function draftFrom(item: PersonalItem): PersonalDraft {
	const interval = intervalFields(item.kind === "periodic" ? item.intervalDays : null);
	return {
		name: item.name,
		note: item.note,
		kind: item.kind,
		intervalValue: interval.value,
		intervalUnit: interval.unit,
		remind: item.remind,
		remindHour: String(item.remindHour).padStart(2, "0"),
	};
}

function intervalDaysOf(draft: PersonalDraft): number | null {
	if (draft.kind !== "periodic") return null;
	const value = Math.floor(Number(draft.intervalValue));
	if (!Number.isFinite(value) || value < 1) return null;
	return Math.min(value * (draft.intervalUnit === "weeks" ? 7 : 1), 3650);
}

/** One patch for everything that changed — null when nothing did. */
export function draftPatch(item: PersonalItem, draft: PersonalDraft): PersonalItemDraftPatch | null {
	const patch: PersonalItemDraftPatch = {};
	const name = draft.name.trim();
	if (name !== "" && name !== item.name) patch.name = name;
	if (draft.note !== item.note) patch.note = draft.note;
	if (draft.kind !== item.kind) patch.kind = draft.kind;
	if (draft.kind === "periodic") {
		const days = intervalDaysOf(draft);
		if (days !== null && days !== item.intervalDays) patch.intervalDays = days;
		if (draft.remind !== item.remind) patch.remind = draft.remind;
		const hour = Number(draft.remindHour);
		if (Number.isFinite(hour) && hour !== item.remindHour) patch.remindHour = hour;
	} else if (item.intervalDays !== null) {
		patch.intervalDays = null;
	}
	return Object.keys(patch).length === 0 ? null : patch;
}

function eventStamp(iso: string): string {
	const at = new Date(iso);
	if (Number.isNaN(at.getTime())) return iso;
	return new Intl.DateTimeFormat("en-GB", {
		timeZone: VIEW_TIME_ZONE,
		day: "numeric",
		month: "short",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(at);
}

export interface PersonalItemDrawerProps {
	item: PersonalItem | null;
	/** Newest first (the route returns them in that order). */
	events: readonly PersonalEvent[];
	onSave?: (patch: PersonalItemDraftPatch) => void | Promise<void>;
	onDone?: () => void;
	onUndoEvent?: (eventId: string) => void;
	onArchive?: (archived: boolean) => void;
	onDelete?: () => void;
	onClose?: () => void;
	/** A check-in or save is in flight. */
	busy?: boolean;
}

export function PersonalItemDrawer({
	item,
	events,
	onSave,
	onDone,
	onUndoEvent,
	onArchive,
	onDelete,
	onClose,
	busy = false,
}: PersonalItemDrawerProps) {
	const [draft, setDraft] = useState<PersonalDraft | null>(() =>
		item === null ? null : draftFrom(item),
	);
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	const [saving, setSaving] = useState(false);
	const itemId = item?.id ?? null;

	// A different item opens a fresh draft; a refetch of the same item never
	// wipes what is being typed.
	useEffect(() => {
		setDraft(item === null ? null : draftFrom(item));
		setConfirmingDelete(false);
		// Reset on identity, not on every render.
	}, [itemId]);

	useEffect(() => {
		if (itemId === null) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.stopPropagation();
			onClose?.();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [itemId, onClose]);

	const save = useCallback(async () => {
		if (item === null || draft === null || saving) return;
		const patch = draftPatch(item, draft);
		if (patch === null) return;
		setSaving(true);
		try {
			await onSave?.(patch);
		} finally {
			setSaving(false);
		}
	}, [item, draft, saving, onSave]);

	if (item === null || draft === null) return null;

	const set = (patch: Partial<PersonalDraft>) => {
		setDraft((current) => (current === null ? current : { ...current, ...patch }));
	};
	const disabled = busy || saving;

	return (
		<aside
			data-testid="personal-drawer"
			aria-label="Personal item"
			className="fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-border bg-background/95 shadow-2xl backdrop-blur sm:w-[420px]"
		>
			<div className="flex items-center gap-2 border-b border-border px-3 py-2">
				<span className="text-xs uppercase tracking-widest text-muted-foreground/70">
					Personal
				</span>
				<span className="ml-auto font-mono text-[11px] text-muted-foreground/50">
					{item.doneCount} check-in{item.doneCount === 1 ? "" : "s"}
				</span>
				<button
					type="button"
					data-testid="personal-drawer-close"
					aria-label="Close personal item"
					onClick={() => onClose?.()}
					className="rounded-sm p-1 text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground pointer-coarse:size-11 pointer-coarse:flex pointer-coarse:items-center pointer-coarse:justify-center"
				>
					<XIcon className="size-3.5" />
				</button>
			</div>

			<div className="flex-1 overflow-y-auto px-4 py-3">
				<input
					data-testid="personal-drawer-name"
					aria-label="Name"
					dir="auto"
					value={draft.name}
					onChange={(event) => set({ name: event.target.value })}
					className="lh-input w-full border-0 bg-transparent font-title text-xl tracking-tight text-foreground"
				/>

				<textarea
					data-testid="personal-drawer-note"
					aria-label="Note"
					dir="auto"
					rows={3}
					placeholder="Note"
					value={draft.note}
					onChange={(event) => set({ note: event.target.value })}
					className="lh-input mt-2 w-full resize-none rounded-sm bg-transparent px-0 py-1 font-prose text-sm text-foreground placeholder:text-muted-foreground/50"
				/>

				<div className="mt-3 flex items-center gap-1" role="group" aria-label="Kind">
					{(["elapsed", "periodic"] as const).map((candidate) => (
						<button
							key={candidate}
							type="button"
							data-testid={`personal-drawer-kind-${candidate}`}
							aria-pressed={draft.kind === candidate}
							onClick={() =>
								// An elapsed item's store default is remind=false; switching
								// it to "Repeats" must arm the reminder, or the checkbox stays
								// silently off. A periodic item keeps its own choice.
								set(
									candidate === "periodic" && draft.kind === "elapsed"
										? { kind: candidate, remind: true }
										: { kind: candidate },
								)
							}
							className={
								draft.kind === candidate
									? "rounded-sm border border-border bg-accent px-1.5 py-0.5 text-[11px] text-foreground pointer-coarse:min-h-11 pointer-coarse:px-3"
									: "rounded-sm border border-transparent px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:px-3"
							}
						>
							{candidate === "elapsed" ? "Just track" : "Repeats"}
						</button>
					))}
				</div>

				{draft.kind === "periodic" ? (
					<div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
						<span>Every</span>
						<input
							type="number"
							min={1}
							aria-label="Interval"
							data-testid="personal-drawer-interval"
							value={draft.intervalValue}
							onChange={(event) => set({ intervalValue: event.target.value })}
							className="lh-input w-16 rounded-sm bg-transparent px-1.5 py-1 font-mono text-xs text-foreground"
						/>
						<select
							aria-label="Interval unit"
							data-testid="personal-drawer-interval-unit"
							value={draft.intervalUnit}
							onChange={(event) =>
								set({ intervalUnit: event.target.value === "weeks" ? "weeks" : "days" })
							}
							className="lh-input rounded-sm bg-transparent px-1 py-1 text-xs text-foreground"
						>
							<option value="days">days</option>
							<option value="weeks">weeks</option>
						</select>
						<label className="flex items-center gap-1">
							<input
								type="checkbox"
								aria-label="Remind me"
								checked={draft.remind}
								onChange={(event) => set({ remind: event.target.checked })}
								className="size-3"
							/>
							Remind
						</label>
						{draft.remind ? (
							<select
								aria-label="Reminder hour"
								data-testid="personal-drawer-remind-hour"
								value={draft.remindHour}
								onChange={(event) => set({ remindHour: event.target.value })}
								className="lh-input rounded-sm bg-transparent px-1 py-1 font-mono text-xs text-foreground"
							>
								{HOURS.map((hour) => (
									<option key={hour} value={hour}>
										{hour}:00
									</option>
								))}
							</select>
						) : null}
					</div>
				) : null}

				<div className="mt-3">
					<button
						type="button"
						data-testid="personal-drawer-done"
						disabled={disabled}
						onClick={() => onDone?.()}
						className="rounded-sm border border-border/60 px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 pointer-coarse:min-h-11 pointer-coarse:px-3"
					>
						Mark done
					</button>
				</div>

				<div className="mt-4 border-t border-border/60 pt-2">
					<p className="mb-1 text-xs uppercase tracking-widest text-muted-foreground/60">
						History
					</p>
					{events.length === 0 ? (
						<p className="text-xs text-muted-foreground/60">No check-ins yet.</p>
					) : (
						<ul data-testid="personal-drawer-history" className="flex flex-col gap-1">
							{events.map((event) => (
								<li
									key={event.id}
									data-testid="personal-drawer-event"
									className="flex items-baseline gap-2 text-[11px] text-muted-foreground"
								>
									<bdi className="w-[92px] shrink-0 tabular-nums text-muted-foreground/60">
										{eventStamp(event.doneAt)}
									</bdi>
									<span className="min-w-0 flex-1 truncate" dir="auto">
										{event.note === null || event.note === "" ? "Logged" : event.note}
									</span>
									<button
										type="button"
										data-testid={`personal-event-undo-${event.id}`}
										aria-label="Undo check-in"
										disabled={disabled}
										onClick={() => onUndoEvent?.(event.id)}
										className="shrink-0 text-muted-foreground/70 transition-colors hover:text-foreground disabled:opacity-40 pointer-coarse:min-h-11"
									>
										Undo
									</button>
								</li>
							))}
						</ul>
					)}
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2 text-[11px]">
				<button
					type="button"
					data-testid="personal-drawer-save"
					disabled={disabled}
					onClick={() => void save()}
					className="rounded-sm border border-border/60 px-2 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 pointer-coarse:min-h-11 pointer-coarse:px-3"
				>
					Save
				</button>
				<button
					type="button"
					data-testid="personal-drawer-archive"
					disabled={disabled}
					onClick={() => onArchive?.(item.archivedAt === null)}
					className="rounded-sm px-2 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 pointer-coarse:min-h-11 pointer-coarse:px-3"
				>
					{item.archivedAt === null ? "Archive" : "Unarchive"}
				</button>
				{confirmingDelete ? (
					<span className="ml-auto flex items-center gap-2">
						<span className="text-muted-foreground/70">Delete permanently?</span>
						<button
							type="button"
							data-testid="personal-drawer-delete-confirm"
							disabled={disabled}
							onClick={() => onDelete?.()}
							className="rounded-sm px-2 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 pointer-coarse:min-h-11 pointer-coarse:px-3"
						>
							Delete
						</button>
						<button
							type="button"
							onClick={() => setConfirmingDelete(false)}
							className="rounded-sm px-2 py-0.5 text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:px-3"
						>
							Cancel
						</button>
					</span>
				) : (
					<button
						type="button"
						data-testid="personal-drawer-delete"
						disabled={disabled}
						onClick={() => setConfirmingDelete(true)}
						className="ml-auto rounded-sm px-2 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 pointer-coarse:min-h-11 pointer-coarse:px-3"
					>
						Delete
					</button>
				)}
			</div>
		</aside>
	);
}
