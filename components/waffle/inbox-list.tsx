"use client";

/**
 * THE INBOX (segment 06, design §8.5, §12.3) — one chronological stream of
 * everything captured, grouped by day, with kind dots, the one muted `why`
 * line, the gold pinned star, and the linked task's badge + inline checkbox.
 *
 * The list is presentational (`InboxList`) so the render pins drive it with
 * a fixed clock and fixture rows; `InboxSurface` is the connected instance
 * `/inbox` mounts: one fetch of the log, then `waffle-changed` (notify-then-
 * fetch) with the project's 250 ms trailing debounce. Day grouping is a
 * local decision in the design's one zone (`Asia/Kuala_Lumpur`) — never
 * `new Date("2026-11-05")`, never `setMonth`.
 *
 * BIDI (segment 22, L3): the row's title and its muted `why` carry
 * `dir="auto"` so an Arabic capture right-aligns in place, and the title's
 * Latin runs go through `BidiText` so a course code inside an Arabic title
 * cannot be reordered. The chrome (day headings, the mono clock, the Task
 * badge) stays LTR — the interface is English.
 *
 * The task badge has a source since segment 26.1: `GET /api/waffle/entries`
 * now carries a compact `task: { id, completedAt, dueAt } | null` per entry
 * (one query for the page), and the checkbox completes through the existing
 * task route. The drawer keeps taking a full `Task`; the compact link is
 * deliberately enough for the row only.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StarIcon } from "lucide-react";
import { EmptySurface } from "@/components/waffle/empty-surface";
import { BidiText, ENTRY_KIND_LABEL, EntryDrawer } from "@/components/waffle/entry-drawer";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { newOutboxKey } from "@/lib/outbox";
import type { Entry } from "@/src/core";

/** The one local zone (design §7.1) — repeated here because components may
 *  not import the server barrel that exports it. */
export const INBOX_TIME_ZONE = "Asia/Kuala_Lumpur";

/** The compact linked task the entries list carries (task 26.1): enough for
 *  the badge and its checkbox, nothing more. */
export interface InboxTaskLink {
	id: string;
	completedAt: string | null;
	dueAt: string | null;
}

/** One stream row: the entry plus the compact task a capture produced. */
export interface InboxItem {
	entry: Entry;
	task: InboxTaskLink | null;
}

/** `YYYY-MM-DD` in the given zone — the grouping key. */
export function localDayKey(iso: string, timeZone = INBOX_TIME_ZONE): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(date);
	const part = (type: "year" | "month" | "day"): string =>
		parts.find((candidate) => candidate.type === type)?.value ?? "";
	return `${part("year")}-${part("month")}-${part("day")}`;
}

/** "17:00" — the row's mono clock stamp. */
export function localTimeLabel(iso: string, timeZone = INBOX_TIME_ZONE): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	return new Intl.DateTimeFormat("en-GB", {
		timeZone,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(date);
}

function shiftDayKey(dayKey: string, days: number): string {
	const at = new Date(`${dayKey}T00:00:00Z`);
	at.setUTCDate(at.getUTCDate() + days);
	return at.toISOString().slice(0, 10);
}

/** "Today" / "Yesterday" / "Sat 8 Nov" — the day heading. Pure. */
export function dayLabel(dayKey: string, todayKey: string): string {
	if (dayKey === todayKey) return "Today";
	if (dayKey === shiftDayKey(todayKey, -1)) return "Yesterday";
	const at = new Date(`${dayKey}T12:00:00Z`);
	if (Number.isNaN(at.getTime())) return dayKey;
	return new Intl.DateTimeFormat("en-GB", {
		timeZone: "UTC",
		weekday: "short",
		day: "numeric",
		month: "short",
	}).format(at);
}

export interface InboxDay {
	key: string;
	label: string;
	items: InboxItem[];
}

/** Group the stream by local day, preserving the incoming (newest-first)
 *  order. Pure. */
export function groupInboxByDay(
	items: readonly InboxItem[],
	now: Date = new Date(),
	timeZone = INBOX_TIME_ZONE,
): InboxDay[] {
	const todayKey = localDayKey(now.toISOString(), timeZone);
	const days = new Map<string, InboxItem[]>();
	for (const item of items) {
		const key = localDayKey(item.entry.createdAt, timeZone);
		const bucket = days.get(key);
		if (bucket === undefined) days.set(key, [item]);
		else bucket.push(item);
	}
	return [...days.entries()].map(([key, grouped]) => ({
		key,
		label: dayLabel(key, todayKey),
		items: grouped,
	}));
}

function KindDot({ kind }: { kind: Entry["kind"] }) {
	return (
		<span
			role="img"
			aria-label={ENTRY_KIND_LABEL[kind]}
			title={ENTRY_KIND_LABEL[kind]}
			data-kind={kind}
			className="mt-[7px] size-1.5 shrink-0 rounded-full bg-muted-foreground/50"
		/>
	);
}

/** The linked task's badge + inline checkbox. */
function TaskFlag({
	task,
	onToggle,
}: {
	task: InboxTaskLink;
	onToggle?: (task: InboxTaskLink) => void;
}) {
	return (
		<span
			data-testid="inbox-task-badge"
			className="mt-0.5 flex shrink-0 items-center gap-1 rounded-sm border border-border/60 px-1.5 py-0.5 text-[11px] uppercase tracking-wider text-muted-foreground"
		>
			<input
				type="checkbox"
				data-testid="inbox-task-checkbox"
				aria-label="Complete task"
				checked={task.completedAt !== null}
				disabled={onToggle === undefined}
				onChange={() => onToggle?.(task)}
				className="size-3 accent-lh-gold"
			/>
			Task
		</span>
	);
}

export function InboxList({
	items,
	now,
	onOpen,
	onToggleTask,
}: {
	items: readonly InboxItem[];
	/** Test seam: the day headings' clock. */
	now?: Date;
	onOpen?: (item: InboxItem) => void;
	onToggleTask?: (task: InboxTaskLink) => void;
}) {
	const days = useMemo(() => groupInboxByDay(items, now), [items, now]);

	if (items.length === 0) {
		return (
			<EmptySurface
				testid="inbox-empty"
				title="Inbox"
				line="Nothing captured yet."
				hint="Press ⌘⇧Space to capture"
			/>
		);
	}

	return (
		<div data-testid="inbox-list" className="flex flex-col gap-4">
			{days.map((day) => (
				<section key={day.key} data-testid="inbox-day" data-day={day.key}>
					<h2 className="mb-1 px-2 text-xs uppercase tracking-widest text-muted-foreground/70">
						{day.label}
					</h2>
					<div className="flex flex-col">
						{day.items.map((item) => (
							<div
								key={item.entry.id}
								data-testid="inbox-row"
								data-kind={item.entry.kind}
								className="flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent/60"
							>
								<button
									type="button"
									onClick={() => onOpen?.(item)}
									className="flex min-w-0 flex-1 items-start gap-3 text-left"
								>
									<span className="w-[44px] shrink-0 pt-0.5 font-mono text-xs tabular-nums text-muted-foreground/70">
										{localTimeLabel(item.entry.createdAt)}
									</span>
									<KindDot kind={item.entry.kind} />
									<span className="min-w-0 flex-1">
										<span
											className="block truncate font-prose text-base text-foreground"
											data-testid="inbox-row-title"
											dir="auto"
										>
											<BidiText text={item.entry.title} />
										</span>
										{item.entry.why !== null && item.entry.why !== "" ? (
											<span
												className="mt-0.5 block truncate font-prose text-sm italic text-muted-foreground"
												dir="auto"
											>
												{item.entry.why}
											</span>
										) : null}
									</span>
									{item.entry.pinned ? (
										<StarIcon
											aria-label="Pinned"
											className="mt-0.5 size-3 shrink-0 text-lh-gold"
										/>
									) : null}
								</button>
								{item.task !== null ? (
									<TaskFlag task={item.task} onToggle={onToggleTask} />
								) : null}
							</div>
						))}
					</div>
				</section>
			))}
		</div>
	);
}

/** The connected inbox: one fetch, then `waffle-changed` (250 ms trailing
 *  debounce, the app's notify-then-fetch law) and reconnect resync. */
export function InboxSurface() {
	const [items, setItems] = useState<InboxItem[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [selected, setSelected] = useState<InboxItem | null>(null);
	const inFlight = useRef(false);

	const refresh = useCallback(async () => {
		if (inFlight.current) return;
		inFlight.current = true;
		try {
			const response = await fetch("/api/waffle/entries?limit=100&includeArchived=0", {
				cache: "no-store",
			});
			if (!response.ok) throw new Error(`status ${response.status}`);
			const body = (await response.json()) as {
				entries?: (Entry & { task?: InboxTaskLink | null })[];
			};
			setItems(
				(body.entries ?? []).map(({ task, ...entry }) => ({
					entry,
					task: task ?? null,
				})),
			);
			setError(null);
		} catch {
			// A transient failure keeps the last snapshot; first load shows the
			// honest quiet line instead of an empty log that pretends to be truth.
			setItems((previous) => previous ?? []);
			setError("Could not load the log yet.");
		} finally {
			inFlight.current = false;
		}
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	useServerEvent("waffle-changed", () => {
		if (debounceRef.current !== null) clearTimeout(debounceRef.current);
		debounceRef.current = setTimeout(() => {
			debounceRef.current = null;
			void refresh();
		}, 250);
	});
	useServerResync(() => void refresh());
	useEffect(
		() => () => {
			if (debounceRef.current !== null) clearTimeout(debounceRef.current);
		},
		[],
	);

	const toggleTask = useCallback(
		async (task: InboxTaskLink) => {
			// The store is the truth: a failure only means the row keeps its
			// stored state until the next waffle-changed refetch reconciles.
			if (task.completedAt !== null) return;
			try {
				await fetch(`/api/waffle/tasks/${task.id}/complete`, {
					method: "POST",
					headers: { "Idempotency-Key": newOutboxKey() },
				});
			} catch {
				/* offline: the next waffle-changed refetch reconciles */
			}
			void refresh();
		},
		[refresh],
	);

	return (
		<div className="mx-auto flex w-full max-w-3xl flex-col px-6 pb-10 pt-6">
			<div className="mb-4 flex items-baseline justify-between">
				<h1 className="font-title text-2xl tracking-tight">Inbox</h1>
				<span className="text-xs text-muted-foreground/60">
					{items === null ? "Loading…" : `${items.length} captured`}
				</span>
			</div>
			{error !== null && items !== null && items.length > 0 ? (
				<p className="mb-2 text-xs text-muted-foreground/60">{error}</p>
			) : null}
			{items === null ? (
				<p className="px-2 py-6 text-xs text-muted-foreground/60">Loading…</p>
			) : (
				<InboxList
					items={items}
					onOpen={setSelected}
					onToggleTask={(task) => void toggleTask(task)}
				/>
			)}
			<EntryDrawer entry={selected?.entry ?? null} onClose={() => setSelected(null)} />
		</div>
	);
}
