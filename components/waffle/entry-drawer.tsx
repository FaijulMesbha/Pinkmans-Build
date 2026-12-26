"use client";

/**
 * THE ENTRY DRAWER (segment 06, design §8.5, §12.3) — one entry, read on the
 * right, in the same shape as the extraction log panel: a fixed hairline
 * drawer from the right, no backdrop, no focus trap (it is a drawer, not a
 * dialog).
 *
 * The body is the log's truth: title and body as typed, the preference's
 * `why`, tags, collection, the linked task when the capture produced one,
 * the read-only activity trail, and a copy action. Segment 07 adds the
 * attachment strip: the drawer refetches `GET /api/waffle/media` when it
 * opens (so a photo uploaded before a restart is still there), renders the
 * thumbnails through `/api/waffle/media/<id>`, and removes one with the
 * strip's button.
 *
 * Presentational: the inbox owns the selected entry and the close state.
 *
 * BIDI (segment 22, L3): the drawer is where a saved Arabic capture is read,
 * so the title and the body carry `dir="auto"` — an Arabic-first line right-
 * aligns and an English-first one still reads left-to-right (deliberately no
 * `dir="rtl"` anywhere: the interface is English). Latin tokens that sit
 * INSIDE an RTL line (a course code, a year) go through `BidiText`, which
 * isolates each run in a `<bdi>` so the surrounding Arabic cannot reorder it.
 */

import { Fragment, useCallback, useEffect, useState, type ReactNode } from "react";
import { CopyIcon, XIcon } from "lucide-react";
import type { Entry, EntryKind, EntryMedia, Task } from "@/src/core";
import { MediaStrip, mediaUrl } from "@/components/waffle/media-strip";

/** The log's kind names — the one spelling used by the row dot and the
 *  drawer header (inbox-list imports it; a second map would drift). */
export const ENTRY_KIND_LABEL: Record<EntryKind, string> = {
	capture: "Capture",
	solution: "Solution",
	preference: "Preference",
	note: "Note",
	win: "Win",
};

/** A Latin-script run inside user text: letters/digits, then anything that
 *  grammar glues to them (more letters/digits, punctuation, spaces) until the
 *  next Arabic letter. */
const LATIN_RUN = /[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{N}\p{P}\p{Zs}]*/gu;

/**
 * Text with every Latin-script run wrapped in `<bdi>`.
 *
 * For a line that may be RTL: the bidi algorithm resolves a run's neutrals
 * from the surrounding paragraph, so "LQAD-2002" inside an Arabic title can
 * swap its hyphen and digits. `<bdi>` gives the token its own directionality
 * and leaves the Arabic around it untouched. On a LTR line it renders
 * identically (a bdi has no visual style), so it is safe everywhere.
 */
export function BidiText({ text }: { text: string }): ReactNode {
	const parts: ReactNode[] = [];
	let last = 0;
	for (const match of text.matchAll(LATIN_RUN)) {
		const at = match.index ?? 0;
		if (at > last) parts.push(text.slice(last, at));
		parts.push(<bdi key={`bdi-${at}`}>{match[0]}</bdi>);
		last = at + match[0].length;
	}
	if (last < text.length) parts.push(text.slice(last));
	return <Fragment>{parts}</Fragment>;
}

/** One read-only activity line (the server's `activity` rows). */
export interface EntryActivity {
	/** ISO-8601 UTC. */
	at: string;
	kind: string;
	label?: string;
}

/** Stable empty prop — a fresh `[]` default would restart the fetch effect. */
const NO_MEDIA: readonly EntryMedia[] = [];

/** Same rows, in the same order? Keeps a caller's inline array literal from
 *  restarting the adopt effect on every render. */
function sameMedia(a: readonly EntryMedia[], b: readonly EntryMedia[]): boolean {
	return a.length === b.length && a.every((row, index) => row.id === b[index]?.id);
}

/** "1 Nov · 10:04" — mono chrome, local zone. Pure. */
export function formatActivityStamp(at: string, timeZone = "Asia/Kuala_Lumpur"): string {
	const date = new Date(at);
	if (Number.isNaN(date.getTime())) return at;
	return new Intl.DateTimeFormat("en-GB", {
		timeZone,
		day: "numeric",
		month: "short",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(date);
}

export function EntryDrawer({
	entry,
	task = null,
	tags = [],
	collection = null,
	activity = [],
	media = NO_MEDIA,
	onClose,
	onCopy,
}: {
	entry: Entry | null;
	task?: Task | null;
	tags?: readonly string[];
	collection?: string | null;
	activity?: readonly EntryActivity[];
	/** The rows the caller already has; the drawer refreshes them on open. */
	media?: readonly EntryMedia[];
	onClose?: () => void;
	onCopy?: () => void;
}) {
	const [copied, setCopied] = useState(false);
	const [mediaRows, setMediaRows] = useState<readonly EntryMedia[]>(media);
	// The cloud-wave capability gates (shown on rows with no text); false
	// until the refetch answers — never claim a feature unconfirmed.
	const [mlFlags, setMlFlags] = useState({ ocr: false, transcript: false });

	// Adopt a caller-supplied list immediately (SSR, an optimistic attach),
	// then let the refetch below replace it with the store's truth.
	useEffect(() => {
		setMediaRows((current) => (sameMedia(current, media) ? current : media));
	}, [media]);

	// Refetch the attachments when the drawer opens on an entry: the server
	// is the truth across a restart, and `waffle-changed` already tells the
	// surfaces when to look again.
	useEffect(() => {
		const id = entry?.id;
		if (id === undefined) return;
		let cancelled = false;
		fetch(`/api/waffle/media?ownerType=entry&ownerId=${encodeURIComponent(id)}`)
			.then((response) => (response.ok ? response.json() : null))
			.then((body: unknown) => {
				if (cancelled || body === null) return;
				if (Array.isArray(body)) {
					// An older host answers the bare list; the strip then says
					// nothing rather than guessing.
					setMediaRows(body as EntryMedia[]);
					return;
				}
				const shaped = body as { media?: EntryMedia[]; ml?: { ocr?: boolean; transcript?: boolean } };
				if (Array.isArray(shaped.media)) setMediaRows(shaped.media);
				if (shaped.ml !== undefined) {
					setMlFlags({ ocr: shaped.ml.ocr === true, transcript: shaped.ml.transcript === true });
				}
			})
			.catch(() => {
				/* the host is away; the rows already in hand stay on screen */
			});
		return () => {
			cancelled = true;
		};
	}, [entry?.id]);

	const removeMedia = useCallback(async (id: string) => {
		// Optimistic: the strip loses the thumbnail at once. A failed DELETE
		// is repaired by the next open's refetch (the server never lost it).
		setMediaRows((current) => current.filter((row) => row.id !== id));
		try {
			await fetch(mediaUrl(id), { method: "DELETE" });
		} catch {
			/* offline; the next open refetches the truth */
		}
	}, []);

	// Escape closes (a drawer, not a trap) — only while an entry is open.
	useEffect(() => {
		if (entry === null) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.stopPropagation();
			onClose?.();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [entry, onClose]);

	if (entry === null) return null;

	const copy = async () => {
		const text = [entry.title, entry.body].filter((part) => part !== "").join("\n\n");
		try {
			await navigator.clipboard.writeText(text);
			setCopied(true);
			onCopy?.();
		} catch {
			// Clipboard denied (an insecure origin, a permission) — the action
			// is honestly unavailable; the words are still on screen.
			setCopied(false);
		}
	};

	return (
		<aside
			data-testid="entry-drawer"
			aria-label="Entry"
			className="fixed inset-y-0 right-0 z-50 flex w-[420px] max-w-[88vw] flex-col border-l border-border bg-background/95 shadow-2xl backdrop-blur"
		>
			<div className="flex items-center gap-2 border-b border-border px-3 py-2">
				<span className="text-xs uppercase tracking-widest text-muted-foreground/70">
					{ENTRY_KIND_LABEL[entry.kind]}
				</span>
				{entry.pinned ? (
					<span aria-label="Pinned" className="text-lh-gold">
						★
					</span>
				) : null}
				<button
					type="button"
					aria-label="Close entry"
					data-testid="entry-drawer-close"
					onClick={() => onClose?.()}
						className="ml-auto rounded-md p-1 text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground pointer-coarse:size-11 pointer-coarse:flex pointer-coarse:items-center pointer-coarse:justify-center"
				>
					<XIcon className="size-3.5" />
				</button>
			</div>

			<div className="flex-1 overflow-y-auto px-4 py-4">
				<h2
					className="font-title text-xl tracking-tight"
					data-testid="entry-drawer-title"
					dir="auto"
				>
					<BidiText text={entry.title} />
				</h2>
				<p className="mt-1 text-[11px] uppercase tracking-wider text-muted-foreground/60">
					{formatActivityStamp(entry.createdAt)}
				</p>

				{entry.body !== "" ? (
					<p
						data-testid="entry-drawer-body"
						dir="auto"
						className="lh-prose mt-3 whitespace-pre-wrap text-foreground"
					>
						{entry.body}
					</p>
				) : null}

				{entry.why !== null && entry.why !== "" ? (
					<p
						data-testid="entry-drawer-why"
						dir="auto"
						className="lh-prose mt-3 italic text-muted-foreground"
					>
						{entry.why}
					</p>
				) : null}

				{mediaRows.length > 0 ? (
					<div data-testid="entry-drawer-media" className="mt-4">
						<MediaStrip
							media={mediaRows}
							onRemove={(id) => void removeMedia(id)}
							ocrConfigured={mlFlags.ocr}
							transcribeConfigured={mlFlags.transcript}
						/>
					</div>
				) : null}

				{tags.length > 0 ? (
					<div data-testid="entry-drawer-tags" className="mt-4 flex flex-wrap gap-1">
						{tags.map((tag) => (
							<span
								key={tag}
								dir="auto"
								className="rounded-sm border border-border/60 px-1.5 py-0.5 text-[11px] uppercase tracking-wider text-muted-foreground"
							>
								<BidiText text={tag} />
							</span>
						))}
					</div>
				) : null}

				{collection !== null ? (
					<p data-testid="entry-drawer-collection" className="mt-3 text-xs text-muted-foreground">
						Collection ·{" "}
						<span className="text-foreground/80" dir="auto">
							<BidiText text={collection} />
						</span>
					</p>
				) : null}

				{task !== null ? (
					<p data-testid="entry-drawer-task" className="mt-3 text-xs text-muted-foreground">
						Task ·{" "}
						<span className="text-foreground/80" dir="auto">
							<BidiText text={task.title} />
						</span>
						{task.completedAt !== null ? " (done)" : ""}
					</p>
				) : null}

				{activity.length > 0 ? (
					<div data-testid="entry-drawer-activity" className="mt-5 border-t border-border/60 pt-3">
						<p className="mb-1.5 text-xs uppercase tracking-widest text-muted-foreground/60">
							Activity
						</p>
						<ul className="flex flex-col gap-1">
							{activity.map((row) => (
								<li
									key={`${row.at}-${row.kind}`}
									className="flex items-baseline gap-2 text-[11px] text-muted-foreground"
								>
									<bdi className="w-[86px] shrink-0 tabular-nums text-muted-foreground/60">
										{formatActivityStamp(row.at)}
									</bdi>
									<span dir="auto">
										<BidiText text={row.label ?? row.kind} />
									</span>
								</li>
							))}
						</ul>
					</div>
				) : null}
			</div>

			<div className="flex items-center gap-2 border-t border-border px-3 py-1.5 text-[10px] text-muted-foreground/60">
				<button
					type="button"
					data-testid="entry-drawer-copy"
					onClick={() => void copy()}
						className="flex items-center gap-1 rounded-md px-2 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:px-3"
				>
					<CopyIcon className="size-3" />
					{copied ? "Copied" : "Copy text"}
				</button>
			</div>
		</aside>
	);
}
