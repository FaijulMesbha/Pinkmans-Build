"use client";

/**
 * THE SEARCH BAR (segment 15, plan 15.3, design §8.7).
 *
 * One box for both questions: type a word (keyword) or describe the memory
 * you cannot name (meaning). Merged is the default — the box fuses both
 * lists — and the two-position Keyword / Meaning toggle forces one side;
 * clicking the active side again releases it back to merged.
 *
 * TYPING IS NEVER BLOCKED: the input is controlled by `query` alone, the
 * fetch is debounced 150 ms, the previous results stay on screen while the
 * next request is in flight, and every request aborts when the text changes.
 *
 * `SearchBarView` is presentational (the SSR pin drives it directly);
 * `SearchBar` owns the state, the debounce and the drawer. The command
 * palette reuses the same route through `fetchSearchResults`.
 */

import { useCallback, useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import {
	SearchResultDrawer,
	SearchResults,
	searchTarget,
	type GroupedSearchResponse,
} from "@/components/waffle/search-results";
import type { SearchMode, WaffleSearchHit } from "@/src/core";

/** Plan 15.3: the box waits this long after the last keystroke. */
export const SEARCH_DEBOUNCE_MS = 150;

export const DEFAULT_SEARCH_LIMIT = 20;

/** User-visible per request; the UI keeps the last response on screen. */
export function searchRequestUrl(
	query: string,
	mode: SearchMode,
	limit: number = DEFAULT_SEARCH_LIMIT,
): string {
	const params = new URLSearchParams({ q: query, mode, limit: String(limit) });
	return `/api/waffle/search?${params.toString()}`;
}

/**
 * The toggle has two sides but three states. Merged is the resting state;
 * pressing a side forces it; pressing the forced side again returns to
 * merged. Pure so the behaviour is pinned without a DOM.
 */
export function nextSearchMode(current: SearchMode, clicked: "keyword" | "meaning"): SearchMode {
	return current === clicked ? "merged" : clicked;
}

/** Fetch one page of results. The one client-side search call. */
export async function fetchSearchResults(
	query: string,
	mode: SearchMode,
	signal?: AbortSignal,
	limit: number = DEFAULT_SEARCH_LIMIT,
): Promise<GroupedSearchResponse> {
	const response = await fetch(searchRequestUrl(query, mode, limit), {
		signal,
		headers: { accept: "application/json" },
	});
	if (!response.ok) throw new Error(`search failed: ${response.status}`);
	return (await response.json()) as GroupedSearchResponse;
}

export interface SearchBarViewProps {
	query: string;
	mode: SearchMode;
	response: GroupedSearchResponse | null;
	onQueryChange: (next: string) => void;
	onModeChange: (next: SearchMode) => void;
	onSelect: (hit: WaffleSearchHit) => void;
	loading?: boolean;
	error?: string | null;
	placeholder?: string;
	autoFocus?: boolean;
}

/** Presentational: the field, the toggle, the honest states, the rows. */
export function SearchBarView({
	query,
	mode,
	response,
	onQueryChange,
	onModeChange,
	onSelect,
	loading = false,
	error = null,
	placeholder = "Search — a word, or describe it",
	autoFocus = false,
}: SearchBarViewProps) {
	return (
		<div data-testid="search-bar" className="flex flex-col gap-2">
			<div className="flex items-center gap-2">
					<input
						data-testid="search-input"
						aria-label="Search"
						type="search"
						value={query}
						autoFocus={autoFocus}
						placeholder={placeholder}
						onChange={(event) => onQueryChange(event.target.value)}
						className="lh-input min-w-0 flex-1 bg-transparent px-2 py-1.5 text-sm text-foreground placeholder:text-muted-foreground/50 pointer-coarse:min-h-11"
					/>
				<div
					role="group"
					aria-label="Search mode"
					data-testid="search-mode"
					className="flex shrink-0 items-center gap-0.5"
				>
					<button
						type="button"
						data-testid="search-mode-keyword"
						aria-pressed={mode === "keyword"}
						onClick={() => onModeChange(nextSearchMode(mode, "keyword"))}
							className={cn(
								"rounded-sm border px-2 py-1 text-[11px] uppercase tracking-wider transition-colors pointer-coarse:min-h-11 pointer-coarse:px-3",
								mode === "keyword"
									? "border-border bg-accent text-foreground"
									: "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
							)}
						>
							Keyword
					</button>
					<button
						type="button"
						data-testid="search-mode-meaning"
						aria-pressed={mode === "meaning"}
						onClick={() => onModeChange(nextSearchMode(mode, "meaning"))}
							className={cn(
								"rounded-sm border px-2 py-1 text-[11px] uppercase tracking-wider transition-colors pointer-coarse:min-h-11 pointer-coarse:px-3",
								mode === "meaning"
									? "border-border bg-accent text-foreground"
									: "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
							)}
						>
							Meaning
					</button>
					{mode === "merged" ? (
						<span
							data-testid="search-mode-merged"
							className="pl-1 text-[10px] uppercase tracking-widest text-muted-foreground/40"
						>
							both
						</span>
					) : null}
				</div>
			</div>
			{query.trim() === "" ? null : (
				<SearchResults
					response={response}
					query={query}
					loading={loading}
					error={error}
					onSelect={onSelect}
				/>
			)}
		</div>
	);
}

export interface SearchBarProps {
	onSelect?: (hit: WaffleSearchHit) => void;
	/** Test seam: the one fetch. Defaults to the real route. */
	fetchResults?: (
		query: string,
		mode: SearchMode,
		signal: AbortSignal,
	) => Promise<GroupedSearchResponse>;
	limit?: number;
	placeholder?: string;
	autoFocus?: boolean;
}

/** The connected box: debounce, abort, drawer. */
export function SearchBar({
	onSelect,
	fetchResults = fetchSearchResults,
	limit = DEFAULT_SEARCH_LIMIT,
	placeholder,
	autoFocus,
}: SearchBarProps) {
	const [query, setQuery] = useState("");
	const [mode, setMode] = useState<SearchMode>("merged");
	const [response, setResponse] = useState<GroupedSearchResponse | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [selected, setSelected] = useState<WaffleSearchHit | null>(null);

	useEffect(() => {
		const text = query.trim();
		if (text === "") {
			setResponse(null);
			setLoading(false);
			setError(null);
			return;
		}

		const controller = new AbortController();
		const timer = setTimeout(() => {
			setLoading(true);
			fetchResults(text, mode, controller.signal)
				.then((next) => {
					if (controller.signal.aborted) return;
					setResponse(next);
					setError(null);
				})
				.catch(() => {
					if (controller.signal.aborted) return;
					setError("Search is unavailable right now.");
				})
				.finally(() => {
					if (!controller.signal.aborted) setLoading(false);
				});
		}, SEARCH_DEBOUNCE_MS);

		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [query, mode, fetchResults]);

	const select = useCallback(
		(hit: WaffleSearchHit) => {
			onSelect?.(hit);
			const target = searchTarget(hit);
			if (target.kind === "navigate") {
				window.location.assign(target.href);
				return;
			}
			setSelected(hit);
		},
		[onSelect],
	);

	return (
		<>
			<SearchBarView
				query={query}
				mode={mode}
				response={response}
				loading={loading}
				error={error}
				onQueryChange={setQuery}
				onModeChange={setMode}
				onSelect={select}
				{...(placeholder === undefined ? {} : { placeholder })}
				{...(autoFocus === undefined ? {} : { autoFocus })}
			/>
			<SearchResultDrawer hit={selected} onClose={() => setSelected(null)} />
		</>
	);
}
