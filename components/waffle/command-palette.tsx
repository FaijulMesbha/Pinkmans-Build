"use client";

/**
 * THE COMMAND PALETTE (segment 10, design §8.4, §12.3, §12.4) — one list of
 * Capture / Navigate / Complete / Reschedule commands (plus Move, the one
 * extra group the keyboard-only acceptance needs), filtered as you type and
 * run with ↑/↓/↵.
 *
 * THE ⌘K QUESTION (recorded as WAVE:DEVIATION 25 in the segment file): the
 * design's prose gives the palette ⌘K, but the upstream registry already
 * binds mod+k to the chat model selector and the brief's 10.4 registry list
 * omits the palette key. The brief wins: the model picker is untouched and
 * the palette ships UNBOUND — it opens on `lh:kbd-command-palette`, which a
 * later segment (15, which owns search + this file) or the owner's rebind
 * decision can bind. Nothing here steals a key.
 *
 * SEGMENT 15 adds a `search` group: while you type, the palette reuses the
 * one search route for its top five results and lists them ABOVE the
 * commands. Search hits are never re-filtered locally (a meaning hit need
 * not contain the words you typed), and selecting one opens the same drawer
 * the search bar opens. The palette still has no key of its own.
 *
 * `paletteCommands` is pure (context in, commands out) so the run actions
 * are pinned without a DOM.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { requestQuickAdd } from "@/components/waffle/quick-add";
import {
	SearchResultDrawer,
	flattenSearchResponse,
	searchTarget,
	type GroupedSearchResponse,
} from "@/components/waffle/search-results";
import type { RescheduleChoice, Section, WaffleSearchHit } from "@/src/core";

/** The unbound open seam (see the header note). */
export const COMMAND_PALETTE_EVENT = "lh:kbd-command-palette";

export const PALETTE_GROUPS = [
	"search",
	"capture",
	"navigate",
	"complete",
	"reschedule",
	"move",
] as const;

export type PaletteGroup = (typeof PALETTE_GROUPS)[number];

export const PALETTE_GROUP_LABEL: Record<PaletteGroup, string> = {
	search: "Results",
	capture: "Capture",
	navigate: "Navigate",
	complete: "Complete",
	reschedule: "Reschedule",
	move: "Move",
};

/** The palette reuses the search box's debounce and shows five rows. */
export const PALETTE_SEARCH_DEBOUNCE_MS = 150;
export const PALETTE_SEARCH_LIMIT = 5;

const PALETTE_SEARCH_OWNER: Record<WaffleSearchHit["ownerType"], string> = {
	task: "Task",
	entry: "Entry",
	course: "Course",
	assessment: "Assessment",
	reading: "Reading",
	lecture: "Lecture",
};

/** One row per search result; selecting it hands the hit to the host. */
export function paletteSearchCommands(
	hits: readonly WaffleSearchHit[],
	onOpen: (hit: WaffleSearchHit) => void,
): PaletteCommand[] {
	return hits.map((hit) => ({
		id: `search-${hit.id}`,
		group: "search",
		label: hit.title === "" ? hit.ownerId : hit.title,
		hint: PALETTE_SEARCH_OWNER[hit.ownerType],
		run: () => onOpen(hit),
	}));
}

/** The route groups; the palette wants one ranked top-N across the groups. */
export function paletteSearchHits(
	response: GroupedSearchResponse,
	limit: number = PALETTE_SEARCH_LIMIT,
): WaffleSearchHit[] {
	return flattenSearchResponse(response).slice(0, limit);
}

export interface PaletteCommand {
	id: string;
	group: PaletteGroup;
	label: string;
	hint?: string;
	run: () => void;
}

/** The four destinations the brief names (Today / Inbox / Memory / Academic). */
export const PALETTE_NAV: readonly { label: string; href: string }[] = [
	{ label: "Today", href: "/" },
	{ label: "Inbox", href: "/inbox" },
	{ label: "Memory", href: "/memory" },
	{ label: "Academic", href: "/academic" },
];

export interface PaletteContext {
	/** The task Complete/Reschedule/Move act on (the list's active row). */
	task?: { id: string; title: string } | null;
	sections?: readonly Section[];
	onCapture?: () => void;
	onNavigate?: (href: string) => void;
	onComplete?: (taskId: string) => void;
	onReschedule?: (taskId: string, choice: RescheduleChoice) => void;
	onMove?: (taskId: string, sectionId: string) => void;
}

/** Build the palette from the current context. Pure. */
export function paletteCommands(context: PaletteContext): PaletteCommand[] {
	const commands: PaletteCommand[] = [
		{
			id: "capture",
			group: "capture",
			label: "Capture anything",
			hint: "⌘⇧Space",
			run: context.onCapture ?? requestQuickAdd,
		},
	];
	for (const destination of PALETTE_NAV) {
		commands.push({
			id: `navigate-${destination.href}`,
			group: "navigate",
			label: destination.label,
			hint: destination.href,
			run: () => context.onNavigate?.(destination.href),
		});
	}
	const task = context.task ?? null;
	if (task !== null) {
		commands.push({
			id: "complete-task",
			group: "complete",
			label: `Complete "${task.title}"`,
			run: () => context.onComplete?.(task.id),
		});
		commands.push({
			id: "reschedule-tomorrow",
			group: "reschedule",
			label: "Reschedule for tomorrow",
			run: () => context.onReschedule?.(task.id, "tomorrow"),
		});
		commands.push({
			id: "reschedule-evening",
			group: "reschedule",
			label: "Reschedule for the next evening",
			run: () => context.onReschedule?.(task.id, "evening"),
		});
		for (const section of context.sections ?? []) {
			commands.push({
				id: `move-${section.id}`,
				group: "move",
				label: `Move to ${section.name}`,
				run: () => context.onMove?.(task.id, section.id),
			});
		}
	}
	return commands;
}

/** Filter by label or group name, case-insensitively. Pure. */
export function filterCommands(
	commands: readonly PaletteCommand[],
	query: string,
): PaletteCommand[] {
	const needle = query.trim().toLowerCase();
	if (needle === "") return [...commands];
	return commands.filter(
		(command) =>
			command.label.toLowerCase().includes(needle) || command.group.includes(needle),
	);
}

/** Walk the list, wrapping at both ends. Pure. */
export function nextPaletteIndex(index: number, delta: number, length: number): number {
	if (length <= 0) return 0;
	return (index + delta + length) % length;
}

export function CommandPalette({
	open,
	commands,
	onClose,
	search,
	onOpenSearchHit,
}: {
	open: boolean;
	commands: readonly PaletteCommand[];
	onClose: () => void;
	/** The one search call (the host passes the route-backed default). */
	search?: (query: string, signal: AbortSignal) => Promise<readonly WaffleSearchHit[]>;
	onOpenSearchHit?: (hit: WaffleSearchHit) => void;
}) {
	const [query, setQuery] = useState("");
	const [index, setIndex] = useState(0);
	const [hits, setHits] = useState<PaletteCommand[]>([]);
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (!open) return;
		setQuery("");
		setIndex(0);
		setHits([]);
		inputRef.current?.focus();
	}, [open]);

	const visible = useMemo(() => filterCommands(commands, query), [commands, query]);

	// Search results only exist while the palette is open and the box has
	// text. The abort is the stale-response guard: a slow semantic request
	// must never overwrite the results for later keystrokes.
	useEffect(() => {
		if (!open || search === undefined) {
			setHits([]);
			return;
		}
		const text = query.trim();
		if (text === "") {
			setHits([]);
			return;
		}
		const controller = new AbortController();
		const timer = setTimeout(() => {
			void search(text, controller.signal)
				.then((rows) => {
					if (!controller.signal.aborted) {
						setHits(paletteSearchCommands(rows, (hit) => onOpenSearchHit?.(hit)));
					}
				})
				.catch(() => {
					if (!controller.signal.aborted) setHits([]);
				});
		}, PALETTE_SEARCH_DEBOUNCE_MS);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [open, query, search, onOpenSearchHit]);

	useEffect(() => {
		setIndex(0);
	}, [query]);

	if (!open) return null;

	const grouped = PALETTE_GROUPS.filter((group) => group !== "search")
		.map((group) => ({
			group,
			commands: visible.filter((command) => command.group === group),
		}))
		.filter((entry) => entry.commands.length > 0);
	const flat = [...hits, ...grouped.flatMap((entry) => entry.commands)];
	const active = flat[index] ?? flat[0] ?? null;

	const runAt = (position: number) => {
		const command = flat[position];
		if (command === undefined) return;
		command.run();
		onClose();
	};

	const row = (command: PaletteCommand) => {
		const position = flat.indexOf(command);
		return (
			<button
				key={command.id}
				type="button"
				data-testid={`command-${command.id}`}
				data-active={command === active ? "true" : undefined}
				onMouseEnter={() => setIndex(position)}
				onClick={() => runAt(position)}
				className={cn(
					"flex w-full items-baseline gap-2 px-4 py-1.5 text-left text-sm text-foreground",
					command === active ? "bg-accent" : "hover:bg-accent/60",
				)}
			>
				<span className="min-w-0 flex-1 truncate">{command.label}</span>
				{command.hint !== undefined ? (
					<span className="font-mono text-[11px] text-muted-foreground/50">{command.hint}</span>
				) : null}
			</button>
		);
	};

	return (
		<div
			data-testid="command-palette"
			role="dialog"
			aria-modal="true"
			aria-label="Command palette"
			className="fixed inset-0 z-50 flex items-start justify-center bg-background/80 pt-[12vh]"
			onClick={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
		>
			<div className="w-[560px] max-w-[92vw] overflow-hidden rounded-md border border-border bg-card shadow-xl">
				<input
					ref={inputRef}
					data-testid="command-palette-input"
					aria-label="Command"
					placeholder="Capture, navigate, complete, reschedule…"
					value={query}
					onChange={(event) => setQuery(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							// The palette is the topmost layer; claim the one Esc.
							event.preventDefault();
							event.stopPropagation();
							onClose();
							return;
						}
						if (event.key === "ArrowDown") {
							event.preventDefault();
							setIndex((current) => nextPaletteIndex(current, 1, flat.length));
							return;
						}
						if (event.key === "ArrowUp") {
							event.preventDefault();
							setIndex((current) => nextPaletteIndex(current, -1, flat.length));
							return;
						}
						if (event.key === "Enter") {
							event.preventDefault();
							runAt(index);
						}
					}}
					className="lh-input w-full border-0 border-b border-border/60 bg-transparent px-4 py-3 text-base text-foreground placeholder:text-muted-foreground/50"
				/>
				<div className="max-h-[52vh] overflow-y-auto py-1" data-testid="command-palette-list">
					{flat.length === 0 ? (
						<p className="px-4 py-3 text-xs text-muted-foreground/60">
							Nothing matches — try fewer words.
						</p>
					) : (
						<>
							{hits.length > 0 ? (
								<div key="search" data-testid="command-palette-results">
									<p className="px-4 pb-0.5 pt-2 text-[11px] uppercase tracking-widest text-muted-foreground/50">
										{PALETTE_GROUP_LABEL.search}
									</p>
									{hits.map(row)}
								</div>
							) : null}
							{grouped.map((entry) => (
								<div key={entry.group}>
									<p className="px-4 pb-0.5 pt-2 text-[11px] uppercase tracking-widest text-muted-foreground/50">
										{PALETTE_GROUP_LABEL[entry.group]}
									</p>
									{entry.commands.map(row)}
								</div>
							))}
						</>
					)}
				</div>
				<div className="flex items-center gap-2 border-t border-border/60 px-4 py-1.5 text-[10px] text-muted-foreground/50">
					<span>↑↓ to walk · ↵ to run · Esc to close</span>
				</div>
			</div>
		</div>
	);
}

/** The mounted host: one window listener, the router, and the caller's task
 *  actions. The palette has no key of its own (see the header note). */
export function CommandPaletteHost({
	task = null,
	sections = [],
	onComplete,
	onReschedule,
	onMove,
	search,
	onOpenSearchHit,
}: {
	task?: { id: string; title: string } | null;
	sections?: readonly Section[];
	onComplete?: (taskId: string) => void;
	onReschedule?: (taskId: string, choice: RescheduleChoice) => void;
	onMove?: (taskId: string, sectionId: string) => void;
	/** Override the top-5 search call (tests, or a surface with its own box). */
	search?: (query: string, signal: AbortSignal) => Promise<readonly WaffleSearchHit[]>;
	/** Override what a selected result does (default: draw it or navigate). */
	onOpenSearchHit?: (hit: WaffleSearchHit) => void;
}) {
	const router = useRouter();
	const [open, setOpen] = useState(false);
	const [selectedHit, setSelectedHit] = useState<WaffleSearchHit | null>(null);

	useEffect(() => {
		const onOpen = () => setOpen(true);
		window.addEventListener(COMMAND_PALETTE_EVENT, onOpen);
		return () => window.removeEventListener(COMMAND_PALETTE_EVENT, onOpen);
	}, []);

	const commands = useMemo(
		() =>
			paletteCommands({
				task,
				sections,
				onCapture: requestQuickAdd,
				onNavigate: (href) => router.push(href),
				onComplete,
				onReschedule,
				onMove,
			}),
		[task, sections, onComplete, onReschedule, onMove, router],
	);

	/** The palette's own top-5 call: one merged request, flattened by score. */
	const searchTopFive = useCallback(
		async (query: string, signal: AbortSignal): Promise<readonly WaffleSearchHit[]> => {
			const response = await fetch(
				`/api/waffle/search?q=${encodeURIComponent(query)}&mode=merged&limit=${PALETTE_SEARCH_LIMIT}`,
				{ signal, headers: { accept: "application/json" } },
			);
			if (!response.ok) return [];
			return paletteSearchHits((await response.json()) as GroupedSearchResponse);
		},
		[],
	);

	const openSearchHit = useCallback(
		(hit: WaffleSearchHit) => {
			if (onOpenSearchHit !== undefined) {
				onOpenSearchHit(hit);
				return;
			}
			const target = searchTarget(hit);
			if (target.kind === "navigate") {
				router.push(target.href);
				return;
			}
			setSelectedHit(hit);
		},
		[onOpenSearchHit, router],
	);

	return (
		<>
			<CommandPalette
				open={open}
				commands={commands}
				onClose={() => setOpen(false)}
				search={search ?? searchTopFive}
				onOpenSearchHit={openSearchHit}
			/>
			<SearchResultDrawer hit={selectedHit} onClose={() => setSelectedHit(null)} />
		</>
	);
}
