"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollTextIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ExtractionLogEntry, ExtractionLogPage, ExtractionLogStage } from "@/src/core";
import { useActivity } from "@/components/activity-dock";
import { useServerEvent, useServerResync } from "@/components/server-events";

/**
 * THE EXTRACTION LOG PANEL (waffle fork, docs/waffle.md #15 — the user
 * asked to SEE what document extraction and auditing are doing, in real
 * time, text being enough): a fixed right-side drawer replaying the
 * extraction journal — every phase transition, every billed model step,
 * every merge count, every failure, live.
 *
 * Why a drawer and not richer chrome: the dock's blobs already carry
 * status (phase, elapsed, cost); what they cannot say is WHAT the model
 * is doing inside a minutes-long call. This panel is that missing text —
 * deliberately a terminal, not a dashboard.
 *
 * Transport (the push architecture's law — notify, then fetch): the
 * journal's records poke "activity-changed" on the events channel; the
 * open panel debounces 250ms (phase bursts) and pulls
 * GET /api/extraction-log?since=<cursor>, appending. Open → snapshot
 * (the tail window) first. Resync (reconnect) and visibility refetch
 * with the cursor — nothing is missed, nothing double-renders (seq
 * guard). Closed → zero traffic: the journal accumulates server-side
 * (in-memory, bounded), the panel catches up on open.
 */

/** "14:03:07" — the line stamp, local time. Exported for tests. */
export function formatJournalTime(at: number): string {
	const d = new Date(at);
	const p = (n: number) => String(n).padStart(2, "0");
	return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** The fixed-width stage tag. "synth" = the consolidation pass (waffle
 *  fork M1's cross-chunk reducer). Exported for tests. */
export function journalStageTag(stage: ExtractionLogStage): string {
	switch (stage) {
		case "pipeline":
			return "pipeline";
		case "queue":
			return "queue";
		case "extract":
			return "extract";
		case "audit":
			return "audit";
		case "merge":
			return "merge";
		case "consolidate":
			return "synth";
	}
}

/** Client-side cap — mirrors the server ring's spirit: the panel shows
 *  the living window, not the whole history. */
const PANEL_ENTRY_CAP = 1000;

/** One journal line, presentational (exported for tests): time, stage
 *  tag, job chip, message — level colors the message, never decorates. */
export function JournalLine({ entry }: { entry: ExtractionLogEntry }) {
	return (
		<div className="flex gap-2" data-level={entry.level} data-stage={entry.stage}>
			<span className="shrink-0 tabular-nums text-muted-foreground/60">{formatJournalTime(entry.at)}</span>
			<span className="inline-block w-[52px] shrink-0 text-muted-foreground/70">{journalStageTag(entry.stage)}</span>
			<span
				className={cn(
					"min-w-0 flex-1 break-words",
					entry.level === "error" ? "text-red-400" : entry.level === "warn" ? "text-amber-400" : "text-foreground/90",
				)}
			>
				<span className="text-muted-foreground/50">{entry.jobKey} · </span>
				{entry.message}
			</span>
		</div>
	);
}

export function ExtractionLogPanel() {
	const { feed, logOpen, setLogOpen } = useActivity();
	const [entries, setEntries] = useState<ExtractionLogEntry[]>([]);
	const cursorRef = useRef(0);
	const openRef = useRef(logOpen);
	openRef.current = logOpen;
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const pinnedRef = useRef(true); // auto-follow unless the user scrolls up
	const [pinned, setPinned] = useState(true);
	const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

	/** One pull. `snapshot` resets to the server's tail window; `since`
	 *  appends only what the cursor hasn't seen (the seq guard also
	 *  covers out-of-order burst responses). */
	const pull = useCallback(async (mode: "snapshot" | "since") => {
		const floor = mode === "snapshot" ? 0 : cursorRef.current;
		try {
			const res = await fetch(mode === "snapshot" ? "/api/extraction-log" : `/api/extraction-log?since=${floor}`);
			if (!res.ok) return; // a blip keeps the last render; the next poke retries
			const page = (await res.json()) as ExtractionLogPage;
			cursorRef.current = Math.max(cursorRef.current, page.cursor);
			setEntries((prev) => {
				const fresh = page.entries.filter((e) => e.seq > floor);
				const merged = mode === "snapshot" ? fresh : [...prev, ...fresh];
				return merged.length > PANEL_ENTRY_CAP ? merged.slice(merged.length - PANEL_ENTRY_CAP) : merged;
			});
		} catch {
			// transport blip: keep the last render, the next poke retries
		}
	}, []);

	// Open → snapshot; close → drop the buffer (a fresh open refetches).
	useEffect(() => {
		if (logOpen) {
			pinnedRef.current = true;
			setPinned(true);
			void pull("snapshot");
		} else {
			setEntries([]);
			cursorRef.current = 0;
		}
	}, [logOpen, pull]);

	// Announced pulls: the journal's poke, debounced per burst (S4 law),
	// and only while open (closed = zero traffic).
	const schedulePull = useCallback(() => {
		if (!openRef.current) return;
		if (debounceRef.current) clearTimeout(debounceRef.current);
		debounceRef.current = setTimeout(() => {
			debounceRef.current = undefined;
			void pull("since");
		}, 250);
	}, [pull]);
	useServerEvent("activity-changed", schedulePull);
	useServerResync(() => {
		if (openRef.current) void pull("since");
	});

	// The visibility nudge (the dock's law): returning to the tab catches up.
	useEffect(() => {
		const onVisibility = () => {
			if (document.visibilityState === "visible" && openRef.current) void pull("since");
		};
		document.addEventListener("visibilitychange", onVisibility);
		return () => document.removeEventListener("visibilitychange", onVisibility);
	}, [pull]);

	// The debounce timer never outlives the panel.
	useEffect(
		() => () => {
			if (debounceRef.current) clearTimeout(debounceRef.current);
		},
		[],
	);

	// Escape closes (a drawer, not a trap).
	useEffect(() => {
		if (!logOpen) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") setLogOpen(false);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [logOpen, setLogOpen]);

	// Auto-follow: stick to the bottom while pinned.
	useEffect(() => {
		const el = scrollRef.current;
		if (el && pinnedRef.current) el.scrollTop = el.scrollHeight;
	}, [entries]);

	if (!logOpen) return null;

	const running = feed.extractions.length;

	return (
		<aside
			data-testid="extraction-log-panel"
			aria-label="Extraction log"
			className="fixed inset-y-0 right-0 z-50 flex w-[420px] max-w-[88vw] flex-col border-l border-border bg-background/95 shadow-2xl backdrop-blur"
		>
			<div className="flex items-center gap-2 border-b border-border px-3 py-2">
				<ScrollTextIcon className="size-3.5 text-muted-foreground" />
				<span className="text-xs uppercase tracking-widest text-muted-foreground/70">Extraction log</span>
				{running > 0 && (
					<span
						data-testid="extraction-log-running"
						className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium tabular-nums text-primary"
					>
						{running} running
					</span>
				)}
				<button
					type="button"
					aria-label="Close extraction log"
					data-testid="extraction-log-close"
					onClick={() => setLogOpen(false)}
					className="ml-auto rounded-md p-1 text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
				>
					<XIcon className="size-3.5" />
				</button>
			</div>
			<div
				ref={scrollRef}
				data-testid="extraction-log-scroll"
				onScroll={(e) => {
					const el = e.currentTarget;
					const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
					pinnedRef.current = atBottom;
					setPinned(atBottom);
				}}
				className="flex-1 overflow-y-auto px-3 py-2 font-mono text-[11px] leading-relaxed"
			>
				{entries.length === 0 ? (
					<div className="py-8 text-center text-muted-foreground/60">
						Nothing yet — the journal fills when an import or session
						extraction runs. Lines also land here for model steps, audit
						verdicts, and merges as they happen.
					</div>
				) : (
					<div className="flex flex-col gap-1">
						{entries.map((entry) => (
							<JournalLine key={entry.seq} entry={entry} />
						))}
					</div>
				)}
			</div>
			<div className="flex items-center gap-2 border-t border-border px-3 py-1.5 text-[10px] text-muted-foreground/60">
				<span className="tabular-nums" data-testid="extraction-log-count">
					{entries.length} line{entries.length === 1 ? "" : "s"}
				</span>
				<span>· live — follows the pipeline</span>
				{!pinned && (
					<button
						type="button"
						data-testid="extraction-log-jump"
						onClick={() => {
							const el = scrollRef.current;
							if (el) {
								el.scrollTop = el.scrollHeight;
								pinnedRef.current = true;
								setPinned(true);
							}
						}}
						className="ml-auto rounded-md px-2 py-0.5 text-primary transition-colors hover:bg-accent"
					>
						Jump to latest ↓
					</button>
				)}
			</div>
		</aside>
	);
}
