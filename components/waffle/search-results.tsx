"use client";

/**
 * THE SEARCH RESULTS (segment 15, plan 15.3, design §8.7).
 *
 * Grouped — Tasks / Entries / Academic — because the box searches everything
 * and the eye sorts by what it is looking at. A row is a button: selecting
 * an entry or a task opens the SAME drawer the Inbox and Today use; an
 * academic row navigates to its course page (the academic surface owns the
 * tab, so search never invents a second assessment editor).
 *
 * Presentational where it can be: `groupedHits`, `searchTarget`,
 * `highlightParts` and `flattenSearchResponse` are pure, so the grouping and
 * the highlight are pinned without a DOM. `SearchResultDrawer` is the one
 * connected piece — it fetches the selected row and mounts the existing
 * drawer component.
 *
 * The server returns HTML-free snippets; the highlight here is presentation
 * only (an accent span, never gold — design §12.2 reserves gold).
 *
 * BIDI (segment 22, L3): a hit's title and snippet carry `dir="auto"` (an
 * Arabic row right-aligns, an English one does not), the title's Latin runs
 * are isolated by `BidiText`, and the mono due date — a neutral run that
 * would be reordered at the edge of an RTL line — is a `<bdi>`. The group
 * headings and the kind chip are chrome and stay LTR.
 */

import { useCallback, useEffect, useState } from "react";
import { BidiText, EntryDrawer } from "@/components/waffle/entry-drawer";
import { TaskDrawer, type TaskDraftPatch } from "@/components/waffle/task-drawer";
import { duplicatePayload } from "@/components/waffle/task-copy";
import { sendWrite } from "@/components/waffle/write";
import { MaterialViewer, materialDetailUrl, type MaterialDetail } from "@/components/waffle/academic/materials-tab";
import {
	localDayKey,
	type Entry,
	type MaterialSearchHit,
	type SearchMode,
	type ViewTask,
	type WaffleSearchHit,
} from "@/src/core";

/** The route's grouped body (`GET /api/waffle/search`). `materials` is
 *  optional so a pre-23 fixture (and an older host) still types; the route
 *  always sends it (segment 23). */
export interface GroupedSearchResponse {
	mode: SearchMode;
	semanticAvailable: boolean;
	tasks: WaffleSearchHit[];
	entries: WaffleSearchHit[];
	academic: WaffleSearchHit[];
	materials?: MaterialSearchHit[];
}

export type SearchGroupKey = "tasks" | "entries" | "academic";

export const SEARCH_GROUP_LABEL: Record<SearchGroupKey, string> = {
	tasks: "Tasks",
	entries: "Entries",
	academic: "Academic",
};

export interface SearchGroup {
	key: SearchGroupKey;
	label: string;
	hits: WaffleSearchHit[];
}

/** The groups in design order, including the empty ones (the caller filters). */
export function groupedHits(response: GroupedSearchResponse): SearchGroup[] {
	return (["tasks", "entries", "academic"] as const).map((key) => ({
		key,
		label: SEARCH_GROUP_LABEL[key],
		hits: response[key],
	}));
}

/** An empty response for the current mode — what a blank query shows. */
export function emptySearchResponse(mode: SearchMode, semanticAvailable = false): GroupedSearchResponse {
	return { mode, semanticAvailable, tasks: [], entries: [], academic: [], materials: [] };
}

/**
 * The palette needs one ranked list across the groups (the route groups but
 * keeps every group ordered by the same merged score). Stable tie-break by
 * id so the same query always produces the same five.
 */
export function flattenSearchResponse(response: GroupedSearchResponse): WaffleSearchHit[] {
	return [...response.tasks, ...response.entries, ...response.academic].sort(
		(a, b) => b.score - a.score || a.id.localeCompare(b.id),
	);
}

/**
 * The material group (segment 23, tasks 23.4/23.6): ONE row per material,
 * already folded by the server, so a 300-page book never lists raw
 * segments. Kept out of `groupedHits` because the shape differs from the
 * drawer hits (`MaterialSearchHit`, not `WaffleSearchHit`).
 */
export function materialHits(response: GroupedSearchResponse): MaterialSearchHit[] {
	return response.materials ?? [];
}

/** "page 42 · 3 matches" — the anchor label the server kept. */
export function materialLocation(hit: MaterialSearchHit): string {
	const label = hit.label.trim() === "" ? hit.anchor : hit.label;
	const count = hit.matchCount === 1 ? "1 match" : `${hit.matchCount} matches`;
	return [label, count].filter((part) => part !== "").join(" · ");
}

export type SearchTarget =
	| { kind: "drawer"; ownerType: "entry" | "task"; ownerId: string }
	| { kind: "navigate"; href: string };

/**
 * Where a result goes. Entries and tasks open their drawer; academic rows
 * open the course page (a course is its own page, an assessment/reading/
 * lecture lives inside its course).
 */
export function searchTarget(
	hit: Pick<WaffleSearchHit, "ownerType" | "ownerId" | "courseId">,
): SearchTarget {
	if (hit.ownerType === "entry" || hit.ownerType === "task") {
		return { kind: "drawer", ownerType: hit.ownerType, ownerId: hit.ownerId };
	}
	if (hit.ownerType === "course") {
		return { kind: "navigate", href: `/academic/${encodeURIComponent(hit.ownerId)}` };
	}
	const course = hit.courseId;
	return course === undefined
		? { kind: "navigate", href: "/academic" }
		: { kind: "navigate", href: `/academic/${encodeURIComponent(course)}` };
}

export interface HighlightPart {
	text: string;
	hit: boolean;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** Split a snippet on the query terms so the client can underline them. */
export function highlightParts(text: string, terms: readonly string[]): HighlightPart[] {
	const needles = [...new Set(terms.map((term) => term.trim()).filter((term) => term !== ""))].sort(
		(a, b) => b.length - a.length,
	);
	if (text === "" || needles.length === 0) return [{ text, hit: false }];

	const pattern = new RegExp(`(${needles.map(escapeRegExp).join("|")})`, "giu");
	const parts: HighlightPart[] = [];
	let last = 0;
	for (const match of text.matchAll(pattern)) {
		const at = match.index ?? 0;
		if (at > last) parts.push({ text: text.slice(last, at), hit: false });
		parts.push({ text: match[0], hit: true });
		last = at + match[0].length;
	}
	if (last < text.length) parts.push({ text: text.slice(last), hit: false });
	return parts;
}

function dueLabel(dueAt: string | undefined): string | null {
	if (dueAt === undefined) return null;
	return localDayKey(dueAt);
}

function HitRow({ hit, terms, onSelect }: { hit: WaffleSearchHit; terms: readonly string[]; onSelect: (hit: WaffleSearchHit) => void }) {
	const due = dueLabel(hit.dueAt);
	return (
		<button
			type="button"
			data-testid="search-hit"
			data-hit-id={hit.id}
			data-owner-type={hit.ownerType}
			onClick={() => onSelect(hit)}
			className="flex w-full items-baseline gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent/60 pointer-coarse:py-2.5"
		>
			<span className="min-w-0 flex-1">
				<span className="block truncate font-prose text-sm text-foreground" data-testid="search-hit-title" dir="auto">
					<BidiText text={hit.title === "" ? hit.ownerId : hit.title} />
				</span>
				{hit.snippet !== "" ? (
					<span className="mt-0.5 block truncate text-xs text-muted-foreground" data-testid="search-hit-snippet" dir="auto">
						{highlightParts(hit.snippet, terms).map((part, index) =>
							part.hit ? (
								<span key={index} className="bg-accent text-foreground">
									{part.text}
								</span>
							) : (
								<span key={index}>{part.text}</span>
							),
						)}
					</span>
				) : null}
			</span>
			{hit.kind !== null ? (
				<span className="shrink-0 rounded-sm border border-border/60 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground/70">
					{hit.kind}
				</span>
			) : null}
			{due === null ? null : (
				<bdi className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground/70">
					{due}
				</bdi>
			)}
		</button>
	);
}

function MaterialHitRow({
	hit,
	terms,
	onSelect,
}: {
	hit: MaterialSearchHit;
	terms: readonly string[];
	onSelect: (hit: MaterialSearchHit) => void;
}) {
	return (
		<button
			type="button"
			data-testid="search-material-hit"
			data-material-id={hit.materialId}
			data-anchor={hit.anchor}
			onClick={() => onSelect(hit)}
			className="flex w-full items-baseline gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent/60 pointer-coarse:py-2.5"
		>
			<span className="min-w-0 flex-1">
				<span
					className="block truncate font-prose text-sm text-foreground"
					data-testid="search-material-hit-title"
					dir="auto"
				>
					<BidiText text={hit.materialTitle === "" ? hit.materialId : hit.materialTitle} />
				</span>
				{hit.snippet === "" ? null : (
					<span
						className="mt-0.5 block truncate text-xs text-muted-foreground"
						data-testid="search-material-hit-snippet"
						dir="auto"
					>
						{highlightParts(hit.snippet, terms).map((part, index) =>
							part.hit ? (
								<span key={index} className="bg-accent text-foreground">
									{part.text}
								</span>
							) : (
								<span key={index}>{part.text}</span>
							),
						)}
					</span>
				)}
			</span>
			<bdi
				data-testid="search-material-hit-location"
				className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-muted-foreground/70"
			>
				{materialLocation(hit)}
			</bdi>
		</button>
	);
}

/**
 * The material viewer as a drawer: fetch the stored segments once and open
 * the read-only viewer AT the hit's anchor (task 23.6 — no PDF viewer).
 */
export function MaterialSearchDrawer({
	hit,
	onClose,
}: {
	hit: MaterialSearchHit | null;
	onClose: () => void;
}) {
	const [detail, setDetail] = useState<MaterialDetail | null>(null);
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		if (hit === null) return;
		let cancelled = false;
		setDetail(null);
		setFailed(false);
		fetch(materialDetailUrl(hit.materialId), { cache: "no-store" })
			.then((response) =>
				response.ok ? response.json() : Promise.reject(new Error(String(response.status))),
			)
			.then((body: unknown) => {
				if (!cancelled) setDetail(body as MaterialDetail);
			})
			.catch(() => {
				if (!cancelled) setFailed(true);
			});
		return () => {
			cancelled = true;
		};
	}, [hit]);

	if (hit === null) return null;
	if (failed) {
		return (
			<p data-testid="search-material-error" className="px-2 py-2 text-xs text-muted-foreground">
				Could not open that material.
			</p>
		);
	}
	if (detail === null) {
		return (
			<p data-testid="search-material-loading" className="px-2 py-2 text-xs text-muted-foreground/60">
				Opening…
			</p>
		);
	}
	return (
		<div className="px-2">
			<MaterialViewer detail={detail} focusAnchor={hit.anchor} onClose={onClose} />
		</div>
	);
}

/**
 * The result list. Honest empty states: "nothing yet — try fewer words"
 * when the box has no hits, and a quiet line when meaning search is off
 * because no embedding provider key is stored (cloud wave: embeddings are
 * cloud calls, there is no local model to provision).
 */
export function SearchResults({
	response,
	query,
	terms,
	loading = false,
	error = null,
	onSelect,
}: {
	response: GroupedSearchResponse | null;
	query: string;
	/** The query's terms for the local highlight; defaults to the words. */
	terms?: readonly string[];
	loading?: boolean;
	error?: string | null;
	onSelect: (hit: WaffleSearchHit) => void;
}) {
	const [openMaterial, setOpenMaterial] = useState<MaterialSearchHit | null>(null);

	if (error !== null) {
		return (
			<p data-testid="search-error" className="px-2 py-2 text-xs text-muted-foreground">
				{error}
			</p>
		);
	}
	if (response === null) {
		return loading ? (
			<p data-testid="search-loading" className="px-2 py-2 text-xs text-muted-foreground/60">
				Searching…
			</p>
		) : null;
	}

	const groups = groupedHits(response).filter((group) => group.hits.length > 0);
	const materials = materialHits(response);
	const highlightTerms = terms ?? query.trim().split(/\s+/u).filter((term) => term !== "");
	const semanticOff = !response.semanticAvailable && response.mode !== "keyword";

	return (
		<div data-testid="search-results" className="flex flex-col gap-3">
			{semanticOff ? (
				<p
					data-testid="search-semantic-unavailable"
					className="px-2 text-xs text-muted-foreground/60"
				>
					Meaning search is off until an embedding provider key is stored — keyword matches only.
				</p>
			) : null}
			{groups.length === 0 && materials.length === 0 ? (
				<p data-testid="search-empty" className="px-2 py-2 text-xs text-muted-foreground/60">
					nothing yet — try fewer words
				</p>
			) : (
				groups.map((group) => (
					<section key={group.key} data-testid={`search-group-${group.key}`}>
						<h3 className="px-2 pb-0.5 text-[11px] uppercase tracking-widest text-muted-foreground/50">
							{group.label}
						</h3>
						{group.hits.map((hit) => (
							<HitRow key={hit.id} hit={hit} terms={highlightTerms} onSelect={onSelect} />
						))}
					</section>
				))
			)}
			{materials.length === 0 ? null : (
				<section data-testid="search-group-materials">
					<h3 className="px-2 pb-0.5 text-[11px] uppercase tracking-widest text-muted-foreground/50">
						Materials
					</h3>
					{materials.map((hit) => (
						<MaterialHitRow
							key={hit.id}
							hit={hit}
							terms={highlightTerms}
							onSelect={setOpenMaterial}
						/>
					))}
				</section>
			)}
			<MaterialSearchDrawer hit={openMaterial} onClose={() => setOpenMaterial(null)} />
			{loading ? (
				<p data-testid="search-loading-more" className="px-2 text-[10px] text-muted-foreground/40">
					Searching…
				</p>
			) : null}
		</div>
	);
}

/**
 * The selected result's drawer. It fetches the owner's full row (the search
 * hit is a summary) and mounts the existing EntryDrawer/TaskDrawer, so a
 * search result edits exactly like the same row from Inbox or Today.
 */
export function SearchResultDrawer({ hit, onClose }: { hit: WaffleSearchHit | null; onClose: () => void }) {
	const [entry, setEntry] = useState<Entry | null>(null);
	const [task, setTask] = useState<ViewTask | null>(null);
	const [failed, setFailed] = useState(false);
	const [writeError, setWriteError] = useState<string | null>(null);
	const [writeNotice, setWriteNotice] = useState<string | null>(null);

	const target = hit === null ? null : searchTarget(hit);
	const ownerType = target?.kind === "drawer" ? target.ownerType : null;
	const ownerId = target?.kind === "drawer" ? target.ownerId : null;

	const loadTask = useCallback(async (id: string): Promise<ViewTask | null> => {
		try {
			const response = await fetch(`/api/waffle/tasks/${encodeURIComponent(id)}`, { cache: "no-store" });
			return response.ok ? ((await response.json()) as ViewTask) : null;
		} catch {
			return null;
		}
	}, []);

	useEffect(() => {
		if (ownerType === null || ownerId === null) return;
		let cancelled = false;
		setEntry(null);
		setTask(null);
		setFailed(false);
		setWriteError(null);
		setWriteNotice(null);
		const url =
			ownerType === "entry"
				? `/api/waffle/entries/${encodeURIComponent(ownerId)}`
				: `/api/waffle/tasks/${encodeURIComponent(ownerId)}`;
		fetch(url)
			.then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
			.then((body: unknown) => {
				if (cancelled) return;
				if (ownerType === "entry") setEntry(body as Entry);
				else setTask(body as ViewTask);
			})
			.catch(() => {
				if (!cancelled) setFailed(true);
			});
		return () => {
			cancelled = true;
		};
	}, [ownerType, ownerId]);

	// Every task write reports its outcome; the drawer shows the sentence.
	const report = useCallback((result: { ok: boolean; message?: string }) => {
		setWriteError(result.ok ? null : (result.message ?? "The write was refused."));
		if (result.ok) setWriteNotice(null);
	}, []);

	const saveTask = useCallback(
		async (patch: TaskDraftPatch) => {
			if (task === null) return;
			const result = await sendWrite(`/api/waffle/tasks/${encodeURIComponent(task.id)}`, {
				method: "PATCH",
				body: patch,
			});
			report(result);
			if (result.ok) setTask(await loadTask(task.id));
		},
		[task, report, loadTask],
	);

	const completeTask = useCallback(
		async (completed: boolean) => {
			if (task === null) return;
			const result = await sendWrite(`/api/waffle/tasks/${encodeURIComponent(task.id)}/complete`, {
				body: { completed },
			});
			report(result);
			if (result.ok) setTask(await loadTask(task.id));
		},
		[task, report, loadTask],
	);

	const duplicateTask = useCallback(async () => {
		if (task === null) return;
		const result = await sendWrite("/api/waffle/tasks", { body: duplicatePayload(task) });
		report(result);
		if (result.ok) setWriteNotice("Duplicated — the copy is in Tasks.");
	}, [task, report]);

	const deleteTask = useCallback(async () => {
		if (task === null) return;
		const result = await sendWrite(`/api/waffle/tasks/${encodeURIComponent(task.id)}`, { method: "DELETE" });
		report(result);
		if (result.ok) onClose();
	}, [task, report, onClose]);

	const addReminder = useCallback(
		async (body: object) => {
			if (task === null) return;
			const result = await sendWrite("/api/waffle/reminders", { body });
			report(result);
			if (result.ok) setTask(await loadTask(task.id));
		},
		[task, report, loadTask],
	);

	const removeReminder = useCallback(
		async (id: string) => {
			if (task === null) return;
			const result = await sendWrite(`/api/waffle/reminders/${encodeURIComponent(id)}`, { method: "DELETE" });
			report(result);
			if (result.ok) setTask(await loadTask(task.id));
		},
		[task, report, loadTask],
	);

	if (hit === null) return null;
	if (target !== null && target.kind === "navigate") return null;
	if (failed) {
		return (
			<p data-testid="search-drawer-error" className="px-2 py-2 text-xs text-muted-foreground">
				Could not open that result.
			</p>
		);
	}
	if (entry !== null) return <EntryDrawer entry={entry} onClose={onClose} />;
	if (task !== null) {
		return (
			<TaskDrawer
				task={task}
				onSave={saveTask}
				onClose={onClose}
				onComplete={(completed) => void completeTask(completed)}
				onDuplicate={() => void duplicateTask()}
				onDelete={() => void deleteTask()}
				onAddReminder={(body) => void addReminder(body)}
				onRemoveReminder={(id) => void removeReminder(id)}
				writeError={writeError}
				writeNotice={writeNotice}
			/>
		);
	}
	return null;
}
