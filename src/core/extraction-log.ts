/**
 * THE EXTRACTION JOURNAL (waffle fork, docs/waffle.md #15 — user-requested
 * real-time extraction observability, 2026-10-30): a bounded in-memory
 * text log of what the extraction/audit/merge pipeline is doing, RIGHT
 * NOW, line by line. Before this module the pipeline narrated only to the
 * server's stdout (main.log in the packaged app) at coarse milestones —
 * a minutes-long model call rendered as total silence in the UI, and the
 * dock's status blob (phase + elapsed) could not say WHAT the model was
 * doing inside a phase. The journal is the missing text: every phase
 * transition, every billed model step, every merge count.
 *
 * SHAPE: a pure core module by law — a globalThis-backed ring buffer
 * (same singleton discipline as events.ts: Next compiles each route as
 * its own module entry, so module-level state would fork per entry) with
 * a monotonic `seq` cursor. Producers call recordExtractionLog; the
 * /api/extraction-log route serves readExtractionLog under the standard
 * desktop gate; the panel component pulls with `since` and appends.
 *
 * TRANSPORT follows the push architecture's notify-then-fetch law (the
 * events bus's header): each record emits "activity-changed" — the FACT
 * that the journal moved — never the data. Consumers (the extraction-log
 * panel, like the dock) fetch truth on receipt. A missed event heals the
 * same way every other consumer heals: resync refetch, snapshot on open.
 *
 * MEMORY-ONLY BY DESIGN: the journal dies with the process. The durable
 * records of extraction (coverage ledger, usage ledgers, the graph
 * itself) already have their own stores; duplicating them would make two
 * sources of truth for data that never needs a second one. The cap keeps
 * a worst-case run (per-step lines across a wide parallel map) bounded;
 * the tail window means an entry beyond the cap is gone, matching the
 * "what is happening" contract — not an audit archive.
 */

import { emit } from "./events.ts";

/** The pipeline stage a line belongs to — the panel colors/groups on it. */
export type ExtractionLogStage =
	/** Whole-source run bookends: start (chunks/tokens/width), done, failed, aborted. */
	| "pipeline"
	/** Chunk queued / waiting (incl. the audit-gate wait). */
	| "queue"
	/** The extractor's model steps. */
	| "extract"
	/** The auditor's model steps + verdict counts. */
	| "audit"
	/** Merge commits (nodes/chains landed). */
	| "merge"
	/** The consolidation pass (waffle fork M1). */
	| "consolidate";

/** One journal line. `seq` is the transport cursor; `at` is epoch ms. */
export interface ExtractionLogEntry {
	seq: number;
	at: number;
	/** The pipeline registry's job key ("src", "src#2", "src:synthesis"). */
	jobKey: string;
	/** The source/chat id the job belongs to (the key's id part). */
	sourceId: string;
	kind: "chat" | "notes";
	stage: ExtractionLogStage;
	level: "info" | "warn" | "error";
	message: string;
}

/** The wire shape of GET /api/extraction-log. */
export interface ExtractionLogPage {
	entries: ExtractionLogEntry[];
	/** Pass as ?since= on the next read to get only newer lines. */
	cursor: number;
}

interface ExtractionLogGlobal {
	__lhExtractionLog?: { seq: number; ring: ExtractionLogEntry[] };
}

/** The ring's entry cap: generous enough for a wide parallel map's
 *  per-step lines across many chunks, small enough to be irrelevant. */
export const EXTRACTION_LOG_CAP = 1500;

/** How many lines a read returns at most (the tail when no cursor is given). */
export const EXTRACTION_LOG_TAIL = 300;

function stash(): NonNullable<ExtractionLogGlobal["__lhExtractionLog"]> {
	const g = globalThis as typeof globalThis & ExtractionLogGlobal;
	return (g.__lhExtractionLog ??= { seq: 0, ring: [] });
}

/** Record one line: stamps seq/at, appends (evicting the oldest beyond
 *  the cap), and announces "activity-changed" — the notify-then-fetch
 *  poke that drives the panel (and refreshes the dock's clocks for free). */
export function recordExtractionLog(
	entry: Omit<ExtractionLogEntry, "seq" | "at">,
): ExtractionLogEntry {
	const s = stash();
	const full: ExtractionLogEntry = { ...entry, seq: ++s.seq, at: Date.now() };
	s.ring.push(full);
	if (s.ring.length > EXTRACTION_LOG_CAP) s.ring.splice(0, s.ring.length - EXTRACTION_LOG_CAP);
	emit("activity-changed", {});
	return full;
}

/** Read lines after `since` (0 = the tail window), oldest first, with the
 *  cursor to pass back. The tail cap keeps the very first snapshot small
 *  no matter how much a long session accumulated. */
export function readExtractionLog(since = 0, limit = EXTRACTION_LOG_TAIL): ExtractionLogPage {
	const s = stash();
	const newer = s.ring.filter((e) => e.seq > since);
	const entries = newer.length > limit ? newer.slice(newer.length - limit) : newer;
	return { entries, cursor: s.seq };
}

/** The journal's current depth (tests + the panel's line counter). */
export function extractionLogDepth(): number {
	return stash().ring.length;
}

/** Wipe the journal (tests; a fresh build's panel starts empty anyway). */
export function clearExtractionLog(): void {
	const s = stash();
	s.seq = 0;
	s.ring.length = 0;
}
