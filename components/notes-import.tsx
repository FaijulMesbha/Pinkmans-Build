"use client";

import { useCallback, useRef, useState } from "react";

// Transport-only types: never import the server's extraction/agent module here.
export interface NotesImportResult {
	requestIndex: number;
	filePath: string;
	ok: boolean;
	outcome: "completed" | "failed" | "partial" | "aborted" | "busy";
	stats?: { nodes: number; chains?: number; droppedChains?: number };
	error?: string;
	code?: string;
	missing?: string[];
	provider?: string;
	slots?: string[];
	/** WAFFLE FORK (M1): non-fatal parse observations (scanned pages, …). */
	warning?: string;
}

/** Validate the entire response before applying any row: a malformed index
 * must never attribute another file's success to this file (same names included). */
export function parseNotesImportResults(
	body: unknown,
	files: readonly File[],
	paths?: readonly string[],
): NotesImportResult[] {
	const invalid = () => new Error("Invalid import response. Please retry the file.");
	if (!body || typeof body !== "object" || !("results" in body) || !Array.isArray(body.results) || body.results.length !== files.length) throw invalid();
	const expectedPath = (index: number) => paths?.[index] ?? files[index]!.name;
	const seen = new Set<number>();
	for (const raw of body.results) {
		if (!raw || typeof raw !== "object") throw invalid();
		const r = raw as NotesImportResult;
		if (!Number.isInteger(r.requestIndex) || r.requestIndex < 0 || r.requestIndex >= files.length || seen.has(r.requestIndex) || r.filePath !== expectedPath(r.requestIndex)) throw invalid();
		seen.add(r.requestIndex);
		if (!["completed", "failed", "partial", "aborted", "busy"].includes(r.outcome) || typeof r.ok !== "boolean" || r.ok !== (r.outcome === "completed")) throw invalid();
		if (r.stats !== undefined && (!r.stats || typeof r.stats !== "object" || !Number.isFinite(r.stats.nodes) || r.stats.nodes < 0 || (r.stats.chains !== undefined && (!Number.isFinite(r.stats.chains) || r.stats.chains < 0)))) throw invalid();
		if (r.ok && !r.stats) throw invalid();
		if (!r.ok && typeof r.error !== "string") throw invalid();
		for (const field of ["error", "code", "provider"] as const) if (r[field] !== undefined && typeof r[field] !== "string") throw invalid();
		for (const field of ["missing", "slots"] as const) if (r[field] !== undefined && (!Array.isArray(r[field]) || !r[field]!.every((v) => typeof v === "string"))) throw invalid();
	}
	return body.results as NotesImportResult[];
}

export interface ImportOptions {
	/** The subject every file in this request belongs to. */
	subject?: string | null;
	/** Per-file relative paths (folder picks / the desktop sync). */
	paths?: readonly string[];
}

/** The path a file claims: an explicit option first, then the folder
 *  picker's own relative path, then the bare name. */
export function importPathOf(file: File, index: number, paths?: readonly string[]): string {
	const explicit = paths?.[index];
	if (explicit !== undefined && explicit !== "") return explicit;
	const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
	return relative !== undefined && relative !== "" ? relative : file.name;
}

/**
 * The subject a folder pick implies. Chromium's `webkitRelativePath`
 * includes the selected root ("Uni/Bahasa Melayu/Week 1.pdf"), so the
 * subject is the first folder INSIDE the root; a two-segment path is a file
 * sitting at the root and has no subject. (The desktop folder sync computes
 * the same idea from paths relative to an explicitly chosen root.)
 */
export function subjectFromRelativePath(path: string): string | null {
	const parts = path.split("/").filter((part) => part !== "" && part !== ".");
	if (parts.length >= 3) return parts[1] ?? null;
	return null;
}

export async function postNotesImport(
	files: readonly File[],
	options: ImportOptions = {},
): Promise<NotesImportResult[]> {
	const form = new FormData();
	for (const file of files) form.append("files", file);
	const paths = files.map((file, index) => importPathOf(file, index, options.paths));
	for (const path of paths) form.append("paths", path);
	const subject = options.subject?.trim();
	if (subject !== undefined && subject !== "") form.append("subject", subject);
	const response = await fetch("/api/graph/import", { method: "POST", body: form });
	let body: unknown;
	try { body = await response.json(); }
	catch { throw new Error(`Import request failed (HTTP ${response.status}): the server returned no JSON. Please retry the file.`); }
	if (!response.ok) {
		const detail = body && typeof body === "object" && "error" in body && typeof body.error === "string" ? `: ${body.error}` : "";
		throw new Error(`Import request failed (HTTP ${response.status})${detail}. Please retry the file.`);
	}
	return parseNotesImportResults(body, files, paths);
}

/** One failed row's display line — the error plus the machine code that
 *  tells the owner which key/slot to fix. Shared by the legacy hook and the
 *  queue so the two surfaces cannot drift. */
export function formatImportFailure(result: NotesImportResult): string {
	return `${result.filePath}: ${result.error}${result.code ? `\n${result.code}${result.provider ? ` — ${result.provider}` : ""}${result.missing?.length ? ` — ${result.missing.join(", ")}` : ""}${result.slots?.length ? ` — ${result.slots.join(", ")}` : ""}` : ""}`;
}
/** Only error text survives a request; selected Files stay request-local. */
export function useNotesImport(callbacks: { onStart?: () => void; onFinish?: () => void } = {}) {
	const [errors, setErrors] = useState<string[]>([]);
	const [importing, setImporting] = useState(false);
	const pending = useRef(false);
	const submit = async (files: File[]) => {
		if (pending.current || files.length === 0) return;
		pending.current = true;
		setImporting(true);
		setErrors([]);
		try {
			callbacks.onStart?.();
			const results = await postNotesImport(files);
			setErrors(results
				.filter((result) => !result.ok)
				.sort((a, b) => a.requestIndex - b.requestIndex)
				.map((r) => `${r.filePath}: ${r.error}${r.code ? `\n${r.code}${r.provider ? ` — ${r.provider}` : ""}${r.missing?.length ? ` — ${r.missing.join(", ")}` : ""}${r.slots?.length ? ` — ${r.slots.join(", ")}` : ""}` : ""}`));
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			setErrors(files.map((file) => `${file.name}: ${message}`));
		} finally {
			pending.current = false;
			setImporting(false);
			callbacks.onFinish?.();
		}
	};
	return {
		errors, importing,
		onImportFiles: (files: FileList | null) => { if (files) void submit(Array.from(files)); },
	};
}

export function NotesImportErrors({ errors }: { errors: readonly string[] }) {
	return <>{errors.map((error, i) => (
		<p key={i} role="alert" className="max-w-full whitespace-pre-wrap break-words text-xs text-red-400">{error}</p>
	))}</>;
}

// ─── THE IMPORT QUEUE (owner, 2026-11-03) ──────────────────────────────────
//
// "Upload too many documents and it refuses" had two causes: one request
// carrying every file (a body cap, and a burst of concurrent model calls),
// and provider 429s failing the whole batch. The queue sends ONE file per
// request, strictly in order, and retries transient refusals with backoff.
// A failure is now per-file, visible, and retryable — never a batch refusal.

export type ImportQueueStatus = "queued" | "running" | "retrying" | "done" | "failed";

export interface ImportQueueItem {
	/** Client-minted, stable across retries. */
	id: string;
	name: string;
	/** The path this file is imported as (folder picks carry their folder). */
	path: string;
	subject: string | null;
	status: ImportQueueStatus;
	attempt: number;
	/** Request-local: the queue holds the File until it settles. */
	file: File;
	error?: string;
	warning?: string;
	stats?: { nodes: number; chains?: number };
}

export const IMPORT_MAX_ATTEMPTS = 3;

/** A failure worth another try: rate limits, gateway/network wobble. A 4xx
 *  (bad key, bad file) is final — retrying cannot fix it. */
export function isTransientImportError(message: string): boolean {
	if (/HTTP (408|429|5\d\d)/.test(message)) return true;
	if (/Invalid import response|no JSON/i.test(message)) return true;
	return /network|fetch failed|Failed to fetch|timeout|timed out|socket/i.test(message);
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface ImportQueueCallbacks {
	onStart?: () => void;
	onFinish?: () => void;
	/** Fired after each item settles (done or finally failed). */
	onItem?: (item: ImportQueueItem) => void;
}

export function useNotesImportQueue(callbacks: ImportQueueCallbacks = {}) {
	const [items, setItems] = useState<ImportQueueItem[]>([]);
	const itemsRef = useRef<ImportQueueItem[]>([]);
	const pendingRef = useRef<string[]>([]);
	const runningRef = useRef(false);
	const counterRef = useRef(0);
	const callbacksRef = useRef(callbacks);
	callbacksRef.current = callbacks;

	const publish = useCallback(() => {
		setItems(itemsRef.current.map((item) => ({ ...item })));
	}, []);

	const patch = useCallback(
		(id: string, update: Partial<ImportQueueItem>) => {
			itemsRef.current = itemsRef.current.map((item) =>
				item.id === id ? { ...item, ...update } : item,
			);
			publish();
		},
		[publish],
	);

	const drain = useCallback(async () => {
		if (runningRef.current) return;
		runningRef.current = true;
		try {
			while (pendingRef.current.length > 0) {
				const id = pendingRef.current.shift()!;
				const item = itemsRef.current.find((candidate) => candidate.id === id);
				if (item === undefined) continue;
				callbacksRef.current.onStart?.();
				try {
					for (let attempt = 1; attempt <= IMPORT_MAX_ATTEMPTS; attempt++) {
						patch(id, { status: "running", attempt, error: undefined });
						try {
							const results = await postNotesImport([item.file], {
								subject: item.subject,
								paths: [item.path],
							});
							const result = results[0];
							if (result === undefined) {
								throw new Error("The server returned no result row. Please retry the file.");
							}
							if (result.ok) {
								patch(id, {
									status: "done",
									stats: result.stats,
									...(result.warning === undefined ? {} : { warning: result.warning }),
								});
							} else if (result.outcome === "busy" && attempt < IMPORT_MAX_ATTEMPTS) {
								patch(id, { status: "retrying", attempt, error: result.error });
								await wait(700 * attempt);
								continue;
							} else {
								patch(id, { status: "failed", error: formatImportFailure(result) });
							}
							break;
						} catch (error) {
							const message = error instanceof Error ? error.message : String(error);
							if (isTransientImportError(message) && attempt < IMPORT_MAX_ATTEMPTS) {
								patch(id, { status: "retrying", attempt, error: message });
								await wait(750 * attempt);
								continue;
							}
							patch(id, { status: "failed", error: message });
							break;
						}
					}
				} finally {
					const settled = itemsRef.current.find((candidate) => candidate.id === id);
					if (settled !== undefined) callbacksRef.current.onItem?.({ ...settled });
					callbacksRef.current.onFinish?.();
				}
			}
		} finally {
			runningRef.current = false;
		}
	}, [patch]);

	const enqueue = useCallback(
		(files: FileList | readonly File[] | null, subject?: string | null) => {
			if (files === null) return;
			const list = Array.from(files);
			if (list.length === 0) return;
			const cleanSubject = subject?.trim() ?? "";
			const added: ImportQueueItem[] = list.map((file) => {
				counterRef.current += 1;
				const path = importPathOf(file, 0, [file.webkitRelativePath || file.name]);
				// A folder pick names each file's own subject; the typed value
				// is the fallback for loose files.
				const derivedSubject = subjectFromRelativePath(path);
				return {
					id: `imp_${Date.now()}_${counterRef.current}`,
					name: file.name,
					path,
					subject: derivedSubject ?? (cleanSubject === "" ? null : cleanSubject),
					status: "queued",
					attempt: 0,
					file,
				};
			});
			itemsRef.current = [...itemsRef.current, ...added];
			pendingRef.current.push(...added.map((entry) => entry.id));
			publish();
			void drain();
		},
		[drain, publish],
	);

	const retry = useCallback(
		(id: string) => {
			const item = itemsRef.current.find((candidate) => candidate.id === id);
			if (item === undefined || item.status === "queued" || item.status === "running") return;
			patch(id, { status: "queued", attempt: 0, error: undefined });
			pendingRef.current.push(id);
			void drain();
		},
		[drain, patch],
	);

	const dismiss = useCallback(
		(id: string) => {
			itemsRef.current = itemsRef.current.filter((item) => item.id !== id);
			pendingRef.current = pendingRef.current.filter((pending) => pending !== id);
			publish();
		},
		[publish],
	);

	const clearFinished = useCallback(() => {
		itemsRef.current = itemsRef.current.filter(
			(item) => item.status === "queued" || item.status === "running" || item.status === "retrying",
		);
		publish();
	}, [publish]);

	return {
		items,
		importing: items.some((item) => item.status === "queued" || item.status === "running" || item.status === "retrying"),
		pending: items.filter((item) => item.status === "queued").length,
		failed: items.filter((item) => item.status === "failed").length,
		enqueue,
		retry,
		dismiss,
		clearFinished,
	};
}

/** The queue's visible half — compact, right-aligned under the graph chrome.
 *  Pure (items in, callbacks out) so the render pin drives it. */
export function ImportQueuePanel({
	items,
	onRetry,
	onDismiss,
	onClearFinished,
}: {
	items: readonly ImportQueueItem[];
	onRetry?: (id: string) => void;
	onDismiss?: (id: string) => void;
	onClearFinished?: () => void;
}) {
	if (items.length === 0) return null;
	const settled = items.filter((item) => item.status === "done" || item.status === "failed").length;
	return (
		<section
			data-testid="import-queue"
			aria-label="Import queue"
			className="w-72 max-w-full rounded-xl border bg-card/90 p-2 text-xs shadow-lg backdrop-blur"
		>
			<div className="mb-1.5 flex items-center gap-2 px-1">
				<span className="text-[11px] text-foreground">Import queue</span>
				<span className="font-mono text-[10px] tabular-nums text-muted-foreground">
					{settled}/{items.length}
				</span>
				{settled > 0 && onClearFinished ? (
					<button
						type="button"
						data-testid="import-queue-clear"
						onClick={onClearFinished}
						className="ml-auto rounded-sm px-1 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						Clear
					</button>
				) : null}
			</div>
			<ul className="m-0 flex max-h-56 list-none flex-col gap-1 overflow-y-auto p-0">
				{items.map((item) => (
					<li
						key={item.id}
						data-testid={`import-item-${item.status}`}
						className="flex items-start gap-1.5 rounded-md border border-border/60 bg-background px-1.5 py-1"
					>
						<span
							aria-hidden="true"
							className={
								item.status === "done"
									? "mt-1 size-1.5 shrink-0 rounded-full bg-emerald-400"
									: item.status === "failed"
										? "mt-1 size-1.5 shrink-0 rounded-full bg-red-400"
										: item.status === "retrying"
											? "mt-1 size-1.5 shrink-0 rounded-full bg-amber-400"
											: "mt-1 size-1.5 shrink-0 rounded-full bg-muted-foreground/40"
							}
						/>
						<span className="min-w-0 flex-1">
							<span className="block truncate text-[11px] text-foreground" title={item.path}>
								{item.name}
							</span>
							<span className="block truncate text-[10px] text-muted-foreground">
								{item.status === "queued"
									? "Waiting"
									: item.status === "running"
										? `Importing${item.attempt > 0 ? ` · attempt ${item.attempt}` : ""}`
										: item.status === "retrying"
											? `Retrying · attempt ${item.attempt}`
											: item.status === "done"
												? `Done · ${item.stats?.nodes ?? 0} node${(item.stats?.nodes ?? 0) === 1 ? "" : "s"}`
												: item.error ?? "Failed"}
							</span>
							{item.subject ? (
								<span className="block truncate text-[10px] text-muted-foreground/70">
									Subject: {item.subject}
								</span>
							) : null}
							{item.warning ? (
								<span className="block whitespace-normal text-[10px] text-amber-400/90">{item.warning}</span>
							) : null}
						</span>
						{item.status === "failed" && onRetry ? (
							<button
								type="button"
								data-testid="import-item-retry"
								onClick={() => onRetry(item.id)}
								className="shrink-0 rounded-sm border px-1 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								Retry
							</button>
						) : null}
						{(item.status === "done" || item.status === "failed") && onDismiss ? (
							<button
								type="button"
								aria-label={`Dismiss ${item.name}`}
								onClick={() => onDismiss(item.id)}
								className="shrink-0 rounded-sm px-1 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								✕
							</button>
						) : null}
					</li>
				))}
			</ul>
		</section>
	);
}

