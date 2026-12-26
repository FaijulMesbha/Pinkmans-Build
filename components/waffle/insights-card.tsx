"use client";

/**
 * THE TWO QUIET CARDS (segment 16, design §8.3 RESURFACED and §8.4 V9).
 *
 * `InsightsCard` is the collapsible "This week" card: four numbers in mono
 * (finished, captured, added, the overdue direction since Monday), one
 * quiet sentence of interpretation, and the per-course workload line. No
 * score, no streak, no red, no streak-shaming — the design's tone rule.
 *
 * `ResurfacedCard` fills Today's RESURFACED slot: it asks the server for the
 * cheap candidate pool (≤ 200 old entries + this week's task titles), picks
 * three deterministically with the pure `pickResurfaced`, and remembers what
 * it showed in localStorage for 14 days so the same memory never comes back
 * inside the window. Dismiss is a quiet "Not now" that stores the ids too. It
 * shows on Mondays and Thursdays only (§8.3), in the context timezone.
 *
 * Both cards are SSR-safe: effects fetch, render never touches `window`.
 */

import { useCallback, useEffect, useState } from "react";
import {
	RESURFACE_COUNT,
	RESURFACE_WINDOW_DAYS,
	VIEW_TIME_ZONE,
	isResurfaceDay,
	pickResurfaced,
	recentResurfacedIds,
	type Entry,
	type ResurfaceShown,
} from "@/src/core";

// ---------------------------------------------------------------------------
// "This week" — the numbers
// ---------------------------------------------------------------------------

/** Structural mirror of `WeekStats` in `src/server/waffle/insights.ts`:
 *  components/ may only import the core barrel, so the UI keeps its own
 *  view of the five fields the route returns. */
export interface WeekStatsView {
	completed: number;
	captured: number;
	added: number;
	overdueTrend: number;
	perCourse: { courseId: string; code: string; open: number }[];
}

const MONO_NUMBER = "font-mono text-lg tabular-nums text-foreground";
const QUIET_LABEL = "text-[10px] uppercase tracking-widest text-muted-foreground/60";

/** The signed overdue direction: "+2" grew, "-1" shrank, "0" steady. */
export function signedTrend(value: number): string {
	if (value > 0) return `+${value}`;
	return String(value);
}

/** The per-course workload line, or null when no course has open work. */
export function courseLine(perCourse: WeekStatsView["perCourse"]): string | null {
	if (perCourse.length === 0) return null;
	return perCourse.map((course) => `${course.code} ${course.open}`).join(" · ");
}

/** One quiet sentence that reads the week without judging it. */
export function weekSentence(stats: WeekStatsView): string {
	if (stats.completed === 0 && stats.added === 0) return "A quiet week.";
	if (stats.added === 0) return "Everything finished was already on the list.";
	if (stats.completed === 0) return "Everything is still ahead.";
	if (stats.completed > stats.added) return "More finished than started.";
	if (stats.completed === stats.added) return "Started and finished in equal measure.";
	return "More came in than went out.";
}

function Stat({ label, value, testid }: { label: string; value: string; testid: string }) {
	return (
		<div data-testid={testid} className="flex flex-col gap-0.5">
			<dt className={QUIET_LABEL}>{label}</dt>
			<dd data-testid={`${testid}-value`} className={MONO_NUMBER}>
				{value}
			</dd>
		</div>
	);
}

/** The "This week" card. Collapsible (native `<details>` — no focus ring, no
 *  extra state); `defaultOpen` is the test/SSR seam. */
export function InsightsCard({
	stats,
	defaultOpen = true,
}: {
	stats: WeekStatsView;
	defaultOpen?: boolean;
}) {
	const courses = courseLine(stats.perCourse);
	return (
		<details
			data-testid="insights-card"
			open={defaultOpen}
			className="rounded-sm border border-border/60 px-2 py-1"
		>
			<summary
				data-testid="insights-summary"
				className="flex cursor-pointer list-none items-baseline justify-between px-1 py-0.5 [&::-webkit-details-marker]:hidden"
			>
				<span className={QUIET_LABEL}>This week</span>
				<span className="font-mono text-[10px] text-muted-foreground/50">▾</span>
			</summary>
			<div className="px-1 pb-1 pt-1">
				<dl data-testid="insights-numbers" className="grid grid-cols-4 gap-2">
					<Stat label="Finished" value={String(stats.completed)} testid="insights-completed" />
					<Stat label="Captured" value={String(stats.captured)} testid="insights-captured" />
					<Stat label="Added" value={String(stats.added)} testid="insights-added" />
					<Stat label="Overdue" value={signedTrend(stats.overdueTrend)} testid="insights-overdue" />
				</dl>
				<p data-testid="insights-sentence" className="mt-2 text-xs text-muted-foreground">
					{weekSentence(stats)}
				</p>
				{courses === null ? null : (
					<p
						data-testid="insights-courses"
						className="mt-1 font-mono text-[11px] tabular-nums text-muted-foreground/70"
					>
						{courses}
					</p>
				)}
			</div>
		</details>
	);
}

const INSIGHTS_URL = "/api/waffle/insights";

/** The connected card: one read on mount, nothing to refetch — the week's
 *  numbers move when work moves, and the page reload brings them. */
export function InsightsCardHost() {
	const [stats, setStats] = useState<WeekStatsView | null>(null);
	useEffect(() => {
		let cancelled = false;
		fetch(INSIGHTS_URL, { cache: "no-store" })
			.then((response) => (response.ok ? response.json() : null))
			.then((body: WeekStatsView | null) => {
				if (cancelled || body === null || typeof body.completed !== "number") return;
				setStats(body);
			})
			.catch(() => {
				/* the card stays absent; the day still works */
			});
		return () => {
			cancelled = true;
		};
	}, []);
	return stats === null ? null : <InsightsCard stats={stats} />;
}

// ---------------------------------------------------------------------------
// Resurfaced — the local "already shown" log
// ---------------------------------------------------------------------------

/** The localStorage key the 14-day log lives under. */
export const RESURFACE_STORAGE_KEY = "lh:waffle-resurfaced";

/** The slice of Storage the card needs (an injectable seam for tests). */
export interface ResurfaceStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

function browserStorage(): ResurfaceStorage | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		// A privacy mode that throws on access simply forgets between loads.
		return null;
	}
}

function isShown(value: unknown): value is ResurfaceShown {
	if (value === null || typeof value !== "object") return false;
	const row = value as Record<string, unknown>;
	return typeof row.id === "string" && row.id !== "" && typeof row.at === "string";
}

/** The stored log, tolerating a hand-edited or older value (junk rows are
 *  dropped, never thrown). */
export function readResurfaceLog(storage: ResurfaceStorage | null): ResurfaceShown[] {
	if (storage === null) return [];
	try {
		const raw = storage.getItem(RESURFACE_STORAGE_KEY);
		if (raw === null) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(isShown).map((row) => ({ id: row.id, at: row.at }));
	} catch {
		return [];
	}
}

/** Append the shown/dismissed ids to the log, keeping only the 14-day
 *  window (the rule never needs older stamps) and a bounded size. */
export function recordResurfaced(
	storage: ResurfaceStorage | null,
	ids: readonly string[],
	now: Date,
): void {
	if (storage === null || ids.length === 0) return;
	const cutoff = now.getTime() - RESURFACE_WINDOW_DAYS * 86_400_000;
	const kept: ResurfaceShown[] = readResurfaceLog(storage).filter((row) => {
		const at = Date.parse(row.at);
		return !Number.isNaN(at) && at >= cutoff;
	});
	const seen = new Set(kept.map((row) => row.id));
	for (const id of ids) {
		if (id === "" || seen.has(id)) continue;
		seen.add(id);
		kept.push({ id, at: now.toISOString() });
	}
	try {
		storage.setItem(RESURFACE_STORAGE_KEY, JSON.stringify(kept.slice(-100)));
	} catch {
		/* quota/blocked: the card still works for this session */
	}
}

const RESURFACE_URL = "/api/waffle/insights/resurface";
const CAPTURED_FADE = "opacity-60";

function shortDate(iso: string): string {
	const at = new Date(iso);
	if (Number.isNaN(at.getTime())) return "";
	return new Intl.DateTimeFormat("en-GB", {
		timeZone: VIEW_TIME_ZONE,
		day: "numeric",
		month: "short",
	}).format(at);
}

/** The presentational three rows (SSR-tested; the card supplies the data). */
export function ResurfacedRows({
	entries,
	onOpen,
	onDismiss,
}: {
	entries: readonly Entry[];
	onOpen?: (entry: Entry) => void;
	onDismiss?: () => void;
}) {
	return (
		<div data-testid="resurfaced-card">
			<ul className="flex flex-col">
				{entries.map((entry) => (
					<li key={entry.id}>
						<button
							type="button"
							data-testid="resurfaced-row"
							data-entry-id={entry.id}
							onClick={() => onOpen?.(entry)}
							className={`flex w-full items-baseline gap-2 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-accent/60 ${CAPTURED_FADE}`}
						>
							<span className="w-[44px] shrink-0 font-mono text-xs tabular-nums text-muted-foreground/70">
								{shortDate(entry.createdAt)}
							</span>
							<span className="truncate font-prose text-sm text-muted-foreground">{entry.title}</span>
						</button>
					</li>
				))}
			</ul>
			<button
				type="button"
				data-testid="resurfaced-dismiss"
				onClick={() => onDismiss?.()}
				className="mt-1 px-2 text-xs text-muted-foreground transition-colors hover:text-foreground"
			>
				Not now
			</button>
		</div>
	);
}

interface ResurfaceFeedBody {
	enabled?: boolean;
	candidates?: Entry[];
	thisWeekText?: string;
}

/** The connected card in Today's RESURFACED slot. It renders the section's
 *  one quiet empty line until (and unless) three old entries are due. */
export function ResurfacedCard({ onOpen }: { onOpen?: (entry: Entry) => void }) {
	const [entries, setEntries] = useState<Entry[]>([]);
	const [dismissed, setDismissed] = useState(false);

	useEffect(() => {
		if (dismissed) return;
		let cancelled = false;
		void (async () => {
			try {
				const response = await fetch(RESURFACE_URL, { cache: "no-store" });
				if (!response.ok) return;
				const feed = (await response.json()) as ResurfaceFeedBody;
				if (cancelled || feed.enabled === false) return;
				const now = new Date();
				if (!isResurfaceDay(now, VIEW_TIME_ZONE)) return;
				const storage = browserStorage();
				const recentlyShown = recentResurfacedIds(readResurfaceLog(storage), now);
				const picked = pickResurfaced({
					candidates: feed.candidates ?? [],
					thisWeekText: feed.thisWeekText ?? "",
					now,
					recentlyShown,
					count: RESURFACE_COUNT,
				});
				if (picked.length === 0) return;
				recordResurfaced(storage, picked.map((entry) => entry.id), now);
				setEntries(picked);
			} catch {
				/* offline: the section keeps its quiet empty line */
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [dismissed]);

	const dismiss = useCallback(() => {
		recordResurfaced(
			browserStorage(),
			entries.map((entry) => entry.id),
			new Date(),
		);
		setDismissed(true);
	}, [entries]);

	if (dismissed || entries.length === 0) {
		return <p className="px-2 py-2 text-xs text-muted-foreground/60">Nothing resurfaced.</p>;
	}
	return <ResurfacedRows entries={entries} onOpen={onOpen} onDismiss={dismiss} />;
}
