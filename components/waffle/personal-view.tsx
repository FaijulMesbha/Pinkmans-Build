"use client";

/**
 * PERSONAL (2026-11-05) — the owner's quiet tracker, rendered in the same
 * calm register as Today and Tasks. Two kinds, one voice: an elapsed item
 * answers "how long since the last check-in", a periodic item answers "how
 * long until the next one". The status copy comes from the pure core model
 * (`buildPersonalSections` / `personalStatus`); this file NEVER re-derives a
 * headline or a detail.
 *
 * `PersonalView` is presentational (fixed sections + a clock in, markup out)
 * so the SSR pins drive it directly. The inline add card is local UI state —
 * the initial static render is the collapsed page, so the pin stays honest.
 *
 * `PersonalSurface` is the connected instance `/personal` mounts: one GET of
 * the item list, `waffle-changed` (notify-then-fetch, 250 ms trailing
 * debounce), reconnect resync, and a 60 s clock tick so "Due today" rolls
 * over at midnight without a reload. Every write is idempotency-keyed; the
 * check-in has an undo line for eight seconds.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { CheckIcon } from "lucide-react";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { PersonalItemDrawer, type PersonalItemDraftPatch } from "@/components/waffle/personal-item-drawer";
import {
	buildPersonalSections,
	type PersonalEvent,
	type PersonalItem,
	type PersonalKind,
	type PersonalRow,
	type PersonalSections,
} from "@/src/core";

const PERSONAL_URL = "/api/waffle/personal?includeArchived=1";

/** The 8 s window the check-in line offers Undo. */
export const PERSONAL_UNDO_MS = 8_000;

/** What the add card sends to `POST /api/waffle/personal/items`. */
export interface PersonalCreateInput {
	name: string;
	kind: PersonalKind;
	intervalDays: number | null;
	remind: boolean;
	remindHour: number;
	note: string;
}

/** The quiet line under the header after a check-in. */
export interface PersonalUndoState {
	name: string;
	eventId: string;
}

export interface PersonalViewProps {
	/** The three groups, already built by `buildPersonalSections`. */
	sections: PersonalSections;
	/** The clock the groups were built against (recorded for the pin). */
	now: Date;
	onDone?: (row: PersonalRow) => void;
	onOpen?: (row: PersonalRow) => void;
	/** Archived rows live in the quiet disclosure, outside the three groups. */
	archivedItems?: readonly PersonalItem[];
	onUnarchive?: (item: PersonalItem) => void;
	/** Open an archived item's drawer (the name button). */
	onOpenArchived?: (item: PersonalItem) => void;
	/** Resolve true when the store accepted the new item; false keeps the
	 *  draft and shows the card's inline refusal line. */
	onAdd?: (input: PersonalCreateInput) => Promise<boolean> | boolean;
	onUndo?: (eventId: string) => void;
	undo?: PersonalUndoState | null;
	error?: string | null;
	/** Item ids whose check request is in flight (the check is disabled). */
	savingIds?: readonly string[];
}

const SECTION_HEADING = "mb-1 px-2 text-xs uppercase tracking-widest text-muted-foreground/70";

const EMPTY_LINE =
	"Nothing tracked yet. Add the things you want to keep an eye on — when you last did them, and how often they come around.";

const HOURS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));

/** One per-write idempotency key. `crypto.randomUUID` is secure-context-only,
 *  and a tablet can load the host over plain `http://<tailnet-ip>:3081`, so
 *  fall back to a time+random key there instead of throwing on a check-in. */
function newWriteKey(): string {
	const cryptoApi = (globalThis as { crypto?: Crypto }).crypto;
	if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
	return `personal_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function PersonalRowView({
	row,
	saving,
	onDone,
	onOpen,
}: {
	row: PersonalRow;
	saving: boolean;
	onDone?: (row: PersonalRow) => void;
	onOpen?: (row: PersonalRow) => void;
}) {
	const { item, status } = row;
	return (
		<div
			data-testid="personal-row"
			data-item-id={item.id}
			data-status={status.kind}
			onClick={() => onOpen?.(row)}
			className="group flex min-h-11 cursor-pointer items-start gap-2 rounded-sm py-1 pl-1 pr-2 transition-colors hover:bg-accent/60"
		>
			<button
				type="button"
				data-testid="personal-check"
				aria-label={`Mark ${item.name} done`}
				title={`Mark ${item.name} done`}
				disabled={saving}
				onClick={(event) => {
					event.stopPropagation();
					onDone?.(row);
				}}
				className="mt-0.5 flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 pointer-coarse:size-11"
			>
				<span
					aria-hidden="true"
					className="flex size-4 items-center justify-center rounded-[3px] border border-border transition-colors group-hover:border-foreground/40"
				>
					<CheckIcon className="size-3 opacity-0 transition-opacity group-hover:opacity-60" />
				</span>
			</button>
			<button
				type="button"
				data-testid="personal-open"
				onClick={(event) => {
					event.stopPropagation();
					onOpen?.(row);
				}}
				className="min-w-0 flex-1 text-left"
			>
				<span className="block truncate text-[15px] text-foreground" dir="auto">
					{item.name}
				</span>
				<span className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
					<bdi
						data-testid="personal-headline"
						className="font-mono text-xs tabular-nums text-muted-foreground"
					>
						{status.headline}
					</bdi>
					{status.detail === null ? null : (
						<span data-testid="personal-detail" className="text-[11px] text-muted-foreground/60" dir="auto">
							{status.detail}
						</span>
					)}
				</span>
			</button>
		</div>
	);
}

export function PersonalView({
	sections,
	now,
	onDone,
	onOpen,
	archivedItems = [],
	onUnarchive,
	onOpenArchived,
	onAdd,
	onUndo,
	undo = null,
	error = null,
	savingIds = [],
}: PersonalViewProps) {
	const [adding, setAdding] = useState(false);
	const [name, setName] = useState("");
	const [kind, setKind] = useState<PersonalKind>("elapsed");
	const [intervalValue, setIntervalValue] = useState("7");
	const [intervalUnit, setIntervalUnit] = useState<"days" | "weeks">("days");
	const [remind, setRemind] = useState(true);
	const [remindHour, setRemindHour] = useState("9");
	const [note, setNote] = useState("");
	const [addError, setAddError] = useState<string | null>(null);
	const [addingBusy, setAddingBusy] = useState(false);

	const tracked = sections.due.length + sections.upcoming.length + sections.tracking.length;
	// The quiet empty state is for a genuinely empty tracker. A tracker whose
	// every item is archived says so instead of claiming nothing is tracked.
	const isEmpty = tracked === 0 && archivedItems.length === 0;
	const activeEmpty = tracked === 0 && archivedItems.length > 0;
	const sectionsToRender = [
		{ id: "due", title: "Due now", rows: sections.due },
		{ id: "upcoming", title: "Upcoming", rows: sections.upcoming },
		{ id: "tracking", title: "Tracking", rows: sections.tracking },
	].filter((section) => section.rows.length > 0);

	const resetForm = () => {
		setName("");
		setKind("elapsed");
		setIntervalValue("7");
		setIntervalUnit("days");
		setRemind(true);
		setRemindHour("9");
		setNote("");
		setAddError(null);
	};

	const cancelAdd = () => {
		setAdding(false);
		resetForm();
	};

	const submitAdd = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (addingBusy) return;
		const trimmed = name.trim();
		if (trimmed === "") {
			setAddError("Give it a name.");
			return;
		}
		let intervalDays: number | null = null;
		if (kind === "periodic") {
			const value = Math.floor(Number(intervalValue));
			if (!Number.isFinite(value) || value < 1) {
				setAddError("Give the interval a positive number.");
				return;
			}
			intervalDays = Math.min(value * (intervalUnit === "weeks" ? 7 : 1), 3650);
		}
		setAddingBusy(true);
		setAddError(null);
		try {
			const accepted = await (onAdd?.({
				name: trimmed,
				kind,
				intervalDays,
				remind: kind === "periodic" ? remind : false,
				remindHour: Number(remindHour),
				note,
			}) ?? false);
			if (!accepted) {
				setAddError("Could not add that item.");
				return;
			}
			setAdding(false);
			resetForm();
		} finally {
			setAddingBusy(false);
		}
	};

	return (
		<div
			data-testid="personal"
			data-now={now.toISOString()}
			className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pb-10 pt-6 sm:px-6"
		>
			<header className="flex flex-wrap items-baseline justify-between gap-2 px-2">
				<div className="flex items-baseline gap-3">
					<h1 className="font-title text-2xl tracking-tight">Personal</h1>
					<span data-testid="personal-count" className="font-mono text-xs text-muted-foreground">
						{sections.dueCount} due · {tracked} tracked
					</span>
				</div>
				{adding ? null : (
					<button
						type="button"
						data-testid="personal-add"
						onClick={() => setAdding(true)}
						className="text-xs text-muted-foreground transition-colors hover:text-foreground pointer-coarse:min-h-11"
					>
						+ Add something
					</button>
				)}
			</header>

			{undo === null ? null : (
				<div
					role="status"
					data-testid="personal-undo"
					className="flex items-center gap-2 px-2 text-xs"
				>
					<span className="text-muted-foreground">{undo.name} logged</span>
					<button
						type="button"
						data-testid="personal-undo-button"
						onClick={() => onUndo?.(undo.eventId)}
						className="text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
					>
						Undo
					</button>
				</div>
			)}

			{error === null ? null : (
				<p data-testid="personal-error" className="px-2 text-xs text-muted-foreground/60">
					{error}
				</p>
			)}

			{adding ? (
				<form
					data-testid="personal-add-form"
					onSubmit={(event) => void submitAdd(event)}
					className="flex flex-col gap-2 rounded-md border border-border bg-card/40 p-3"
				>
					<input
						autoFocus
						aria-label="Name"
						placeholder="Name"
						dir="auto"
						value={name}
						onChange={(event) => setName(event.target.value)}
						className="lh-input w-full rounded-sm bg-transparent px-2 py-1 text-sm text-foreground placeholder:text-muted-foreground/50"
					/>
					<div role="group" aria-label="Kind" className="flex items-center gap-1">
						{(["elapsed", "periodic"] as const).map((candidate) => (
							<button
								key={candidate}
								type="button"
								data-testid={`personal-add-kind-${candidate}`}
								aria-pressed={kind === candidate}
								onClick={() => setKind(candidate)}
								className={
									kind === candidate
										? "rounded-sm border border-border bg-accent px-2 py-0.5 text-[11px] text-foreground pointer-coarse:min-h-11 pointer-coarse:px-3"
										: "rounded-sm border border-transparent px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:px-3"
								}
							>
								{candidate === "elapsed" ? "Just track" : "Repeats"}
							</button>
						))}
					</div>
					{kind === "periodic" ? (
						<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
							<span>Every</span>
							<input
								type="number"
								min={1}
								aria-label="Interval"
								value={intervalValue}
								onChange={(event) => setIntervalValue(event.target.value)}
								className="lh-input w-16 rounded-sm bg-transparent px-1.5 py-1 font-mono text-xs text-foreground"
							/>
							<select
								aria-label="Interval unit"
								value={intervalUnit}
								onChange={(event) => setIntervalUnit(event.target.value === "weeks" ? "weeks" : "days")}
								className="lh-input rounded-sm bg-transparent px-1 py-1 text-xs text-foreground"
							>
								<option value="days">days</option>
								<option value="weeks">weeks</option>
							</select>
							<label className="flex items-center gap-1">
								<input
									type="checkbox"
									aria-label="Remind me"
									checked={remind}
									onChange={(event) => setRemind(event.target.checked)}
									className="size-3"
								/>
								Remind
							</label>
							{remind ? (
								<select
									aria-label="Reminder hour"
									value={remindHour}
									onChange={(event) => setRemindHour(event.target.value)}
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
					<textarea
						aria-label="Note"
						placeholder="Note (optional)"
						rows={2}
						dir="auto"
						value={note}
						onChange={(event) => setNote(event.target.value)}
						className="lh-input w-full resize-none rounded-sm bg-transparent px-2 py-1 text-xs text-foreground placeholder:text-muted-foreground/50"
					/>
					{addError === null ? null : (
						<p data-testid="personal-add-error" className="text-[11px] text-muted-foreground/70">
							{addError}
						</p>
					)}
					<div className="flex items-center gap-2">
						<button
							type="submit"
							disabled={addingBusy}
							className="rounded-sm border border-border px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 pointer-coarse:min-h-11 pointer-coarse:px-3"
						>
							Add
						</button>
						<button
							type="button"
							onClick={cancelAdd}
							className="rounded-sm px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:px-3"
						>
							Cancel
						</button>
					</div>
				</form>
			) : null}

			{isEmpty ? (
				<section
					data-testid="personal-empty"
					className="flex min-h-[40vh] flex-col items-center justify-center gap-3 px-6 text-center"
				>
					<p className="max-w-sm font-prose text-sm text-muted-foreground">{EMPTY_LINE}</p>
					<button
						type="button"
						data-testid="personal-add-empty"
						onClick={() => setAdding(true)}
						className="text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline pointer-coarse:min-h-11"
					>
						+ Add something
					</button>
				</section>
			) : activeEmpty ? (
				<p data-testid="personal-no-active" className="px-2 text-xs text-muted-foreground/60">
					No active items — see Archived below.
				</p>
			) : (
				sectionsToRender.map((section) => (
					<section key={section.id} data-testid={`personal-section-${section.id}`}>
						<h2 className={SECTION_HEADING}>{section.title}</h2>
						<ul className="flex flex-col">
							{section.rows.map((row) => (
								<li key={row.item.id}>
									<PersonalRowView
										row={row}
										saving={savingIds.includes(row.item.id)}
										onDone={onDone}
										onOpen={onOpen}
									/>
								</li>
							))}
						</ul>
					</section>
				))
			)}

			{archivedItems.length === 0 ? null : (
				<details data-testid="personal-archived" className="mt-2 px-2">
					<summary className="cursor-pointer list-none text-xs text-muted-foreground/60 transition-colors hover:text-foreground">
						Archived ({archivedItems.length})
					</summary>
					<ul className="mt-1 flex flex-col">
						{archivedItems.map((archived) => (
							<li
								key={archived.id}
								data-testid="personal-archived-row"
								data-item-id={archived.id}
								className="flex min-h-11 items-center gap-2 rounded-sm py-1 pl-1 pr-2 transition-colors hover:bg-accent/60"
							>
								<button
									type="button"
									data-testid="personal-archived-open"
									onClick={() => onOpenArchived?.(archived)}
									className="min-w-0 flex-1 truncate text-left text-[15px] text-muted-foreground"
									dir="auto"
								>
									{archived.name}
								</button>
								<span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground/60">
									Archived
								</span>
								<button
									type="button"
									data-testid={`personal-unarchive-${archived.id}`}
									aria-label={`Unarchive ${archived.name}`}
									onClick={() => onUnarchive?.(archived)}
									className="shrink-0 text-xs text-muted-foreground/70 underline-offset-2 transition-colors hover:text-foreground hover:underline pointer-coarse:min-h-11"
								>
									Unarchive
								</button>
							</li>
						))}
					</ul>
				</details>
			)}
		</div>
	);
}

// ---------------------------------------------------------------------------
// The connected surface
// ---------------------------------------------------------------------------

async function readJson<T>(url: string): Promise<T | null> {
	try {
		const response = await fetch(url, { cache: "no-store" });
		if (!response.ok) return null;
		return (await response.json()) as T;
	} catch {
		return null;
	}
}

/** A failed write's server message when it has one, else the quiet fallback.
 *  The store's refusals are short and human ("name must be …"), so showing
 *  them beats a generic line. */
async function failureMessage(response: Response, fallback: string): Promise<string> {
	try {
		const body = (await response.json()) as { error?: unknown };
		if (typeof body.error === "string" && body.error !== "") return body.error;
	} catch {
		/* a non-JSON failure keeps the fallback */
	}
	return fallback;
}

export function PersonalSurface() {
	const [items, setItems] = useState<PersonalItem[] | null>(null);
	const [now, setNow] = useState<Date>(() => new Date());
	const [selected, setSelected] = useState<PersonalItem | null>(null);
	const [events, setEvents] = useState<PersonalEvent[]>([]);
	const [undo, setUndo] = useState<PersonalUndoState | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [savingIds, setSavingIds] = useState<string[]>([]);
	const inFlight = useRef(false);
	const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const selectedIdRef = useRef<string | null>(null);
	selectedIdRef.current = selected?.id ?? null;

	const refresh = useCallback(async () => {
		if (inFlight.current) return;
		inFlight.current = true;
		try {
			const body = await readJson<PersonalItem[]>(PERSONAL_URL);
			if (body === null) throw new Error("personal");
			const next = Array.isArray(body) ? body : [];
			setItems(next);
			setSelected((previous) =>
				previous === null ? null : (next.find((item) => item.id === previous.id) ?? previous),
			);
			setError(null);
		} catch {
			// A transient failure keeps the last snapshot; the first load says so
			// rather than pretending an empty tracker is the truth.
			setItems((previous) => previous ?? []);
			setError("Could not load your personal items yet.");
		} finally {
			inFlight.current = false;
		}
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	useServerEvent("waffle-changed", () => {
		if (debounceRef.current !== null) clearTimeout(debounceRef.current);
		debounceRef.current = setTimeout(() => {
			debounceRef.current = null;
			void refresh();
		}, 250);
	});
	useServerResync(() => void refresh());

	// The day labels roll over at midnight: a 60 s tick rebuilds the sections,
	// so "Due in 1 day" becomes "Due today" while the page stays open.
	useEffect(() => {
		const timer = setInterval(() => setNow(new Date()), 60_000);
		return () => clearInterval(timer);
	}, []);

	useEffect(
		() => () => {
			if (debounceRef.current !== null) clearTimeout(debounceRef.current);
			if (undoTimer.current !== null) clearTimeout(undoTimer.current);
		},
		[],
	);

	// The page shows the three active groups; archived rows live in the quiet
	// disclosure below them, so an accidental Archive stays recoverable.
	const active = useMemo(
		() => (items ?? []).filter((item) => item.archivedAt === null),
		[items],
	);
	const archived = useMemo(
		() => (items ?? []).filter((item) => item.archivedAt !== null),
		[items],
	);
	const sections = useMemo(() => buildPersonalSections(active, now), [active, now]);

	const loadItem = useCallback(async (id: string) => {
		const body = await readJson<{ item?: PersonalItem; events?: PersonalEvent[] }>(
			`/api/waffle/personal/items/${encodeURIComponent(id)}`,
		);
		if (body === null) return;
		if (body.item !== undefined) setSelected(body.item);
		setEvents(Array.isArray(body.events) ? body.events : []);
	}, []);

	const showUndo = useCallback((itemName: string, eventId: string) => {
		if (undoTimer.current !== null) clearTimeout(undoTimer.current);
		setUndo({ name: itemName, eventId });
		undoTimer.current = setTimeout(() => {
			undoTimer.current = null;
			setUndo(null);
		}, PERSONAL_UNDO_MS);
	}, []);

	const logDone = useCallback(
		async (item: PersonalItem): Promise<boolean> => {
			setSavingIds((previous) => (previous.includes(item.id) ? previous : [...previous, item.id]));
			try {
				const response = await fetch(
					`/api/waffle/personal/items/${encodeURIComponent(item.id)}/done`,
					{
						method: "POST",
						headers: {
							"content-type": "application/json",
							"Idempotency-Key": newWriteKey(),
						},
					},
				);
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				const body = (await response.json()) as { item?: PersonalItem; event?: PersonalEvent };
				const eventId = body.event?.id;
				const fresh = body.item;
				if (eventId !== undefined) showUndo(item.name, eventId);
				setError(null);
				await refresh();
				if (fresh !== undefined) {
					setSelected((previous) => (previous !== null && previous.id === item.id ? fresh : previous));
				}
				if (selectedIdRef.current === item.id) await loadItem(item.id);
				return eventId !== undefined;
			} catch {
				setError("Could not log that check-in.");
				return false;
			} finally {
				setSavingIds((previous) => previous.filter((id) => id !== item.id));
			}
		},
		[refresh, showUndo, loadItem],
	);

	const undoEvent = useCallback(
		async (eventId: string) => {
			try {
				const response = await fetch(
					`/api/waffle/personal/events/${encodeURIComponent(eventId)}`,
					{ method: "DELETE" },
				);
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				setError(null);
			} catch {
				setError("Could not undo that check-in.");
			}
			await refresh();
			if (selectedIdRef.current !== null) await loadItem(selectedIdRef.current);
		},
		[refresh, loadItem],
	);

	const undoDone = useCallback(async () => {
		const current = undo;
		if (current === null) return;
		if (undoTimer.current !== null) {
			clearTimeout(undoTimer.current);
			undoTimer.current = null;
		}
		setUndo(null);
		await undoEvent(current.eventId);
	}, [undo, undoEvent]);

	const openById = useCallback(
		(item: PersonalItem) => {
			setSelected(item);
			setEvents([]);
			void loadItem(item.id);
		},
		[loadItem],
	);

	const openItem = useCallback((row: PersonalRow) => openById(row.item), [openById]);

	const create = useCallback(
		async (input: PersonalCreateInput): Promise<boolean> => {
			try {
				const response = await fetch("/api/waffle/personal/items", {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"Idempotency-Key": newWriteKey(),
					},
					body: JSON.stringify(input),
				});
				if (!response.ok) {
					const detail = (await response.json().catch(() => ({}))) as { error?: string };
					setError(detail.error ?? "The personal item was not created.");
					return false;
				}
				setError(null);
				await refresh();
				return true;
			} catch {
				setError("Could not reach the store — the item was not created.");
				return false;
			}
		},
		[refresh],
	);

	const save = useCallback(
		async (patch: PersonalItemDraftPatch) => {
			if (selected === null) return;
			const id = selected.id;
			try {
				const response = await fetch(`/api/waffle/personal/items/${encodeURIComponent(id)}`, {
					method: "PATCH",
					headers: {
						"content-type": "application/json",
						"Idempotency-Key": newWriteKey(),
					},
					body: JSON.stringify(patch),
				});
				if (!response.ok) {
					setError(await failureMessage(response, "Could not save that item."));
				} else {
					const fresh = (await response.json()) as PersonalItem;
					setSelected((previous) => (previous !== null && previous.id === id ? fresh : previous));
					setError(null);
				}
			} catch {
				setError("Could not save that item.");
			}
			await refresh();
		},
		[selected, refresh],
	);

	const setArchived = useCallback(
		async (item: PersonalItem, archived: boolean) => {
			try {
				const response = await fetch(
					`/api/waffle/personal/items/${encodeURIComponent(item.id)}`,
					{
						method: "PATCH",
						headers: {
							"content-type": "application/json",
							"Idempotency-Key": newWriteKey(),
						},
						body: JSON.stringify({ archived }),
					},
				);
				if (!response.ok) {
					setError(
						await failureMessage(
							response,
							archived ? "Could not archive that item." : "Could not unarchive that item.",
						),
					);
				} else {
					setError(null);
					setSelected(null);
					setEvents([]);
				}
			} catch {
				setError(archived ? "Could not archive that item." : "Could not unarchive that item.");
			}
			await refresh();
		},
		[refresh],
	);

	const removeItem = useCallback(
		async (item: PersonalItem) => {
			try {
				const response = await fetch(
					`/api/waffle/personal/items/${encodeURIComponent(item.id)}`,
					{ method: "DELETE" },
				);
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				setError(null);
				setSelected(null);
				setEvents([]);
			} catch {
				setError("Could not delete that item.");
			}
			await refresh();
		},
		[refresh],
	);

	if (items === null) {
		return (
			<div className="mx-auto w-full max-w-3xl px-6 pb-10 pt-6">
				<p className="px-2 py-6 text-xs text-muted-foreground/60">Loading…</p>
			</div>
		);
	}

	return (
		<>
			<PersonalView
				sections={sections}
				now={now}
				onDone={(row) => void logDone(row.item)}
				onOpen={openItem}
				archivedItems={archived}
				onUnarchive={(item) => void setArchived(item, false)}
				onOpenArchived={openById}
				onAdd={create}
				onUndo={() => void undoDone()}
				undo={undo}
				error={error}
				savingIds={savingIds}
			/>
			<PersonalItemDrawer
				item={selected}
				events={events}
				busy={selected !== null && savingIds.includes(selected.id)}
				onSave={(patch) => void save(patch)}
				onDone={() => {
					if (selected !== null) void logDone(selected);
				}}
				onUndoEvent={(eventId) => void undoEvent(eventId)}
				onArchive={(archived) => {
					if (selected !== null) void setArchived(selected, archived);
				}}
				onDelete={() => {
					if (selected !== null) void removeItem(selected);
				}}
				onClose={() => {
					setSelected(null);
					setEvents([]);
				}}
			/>
		</>
	);
}
