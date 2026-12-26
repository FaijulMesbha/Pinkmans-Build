/**
 * THE SHARED GRAPH WRITER (guest-session wave, 2026-11-03) — owner-side
 * half of the guest's read-only graph mirror.
 *
 * The guest is a SECOND app process with its OWN data dir (process
 * isolation is the whole privacy story), so it cannot read the owner's
 * graph ledgers through the stores — and it must never try: concurrent
 * reads over live ledgers would race the owner's writes. Instead the
 * OWNER's process periodically exports its assembled graph view to ONE
 * JSON file (data/graph/shared-snapshot.json, tmp+rename atomic) and the
 * guest process reads that file (LH_SHARED_GRAPH_FILE). The guest sees
 * exactly what the owner's graph page renders — nodes, chains, subjects —
 * never the ledgers themselves, and at most one sync interval stale.
 *
 * Change detection is the graph's own fs-counter: graphRevision() (max
 * mtime across the ledgers) — when it hasn't moved, nothing is written.
 * OWNER PROCESS ONLY: the writer refuses to run in guest mode, so the
 * mirror can never try to re-export itself.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { graphRevision, graphView } from "./graph.ts";
import { isGuestMode } from "./guest.ts";

/** The owner-side export file: data/graph/shared-snapshot.json. */
export const SHARED_SNAPSHOT_FILE = path.join(PATHS.graph, "shared-snapshot.json");

/** Export cadence — a courtesy mirror, allowed to lag this long. */
const SHARED_GRAPH_SYNC_MS = 60_000;

interface SharedGraphGlobals {
	timer: ReturnType<typeof setInterval> | null;
	/** The revision this process last exported (or attempted to). */
	lastRevision: number;
}
const globals = globalThis as { __lhSharedGraph?: SharedGraphGlobals };
const singleton: SharedGraphGlobals = (globals.__lhSharedGraph ??= { timer: null, lastRevision: -1 });

/** One export pass: when the graph moved since the last SUCCESSFUL export,
 *  write the assembled view atomically. The revision stamp lands only after
 *  the write succeeds, so a failed pass (a ledger mid-rewrite) retries on
 *  the next tick. Exported for tests (the timer just calls this). Returns
 *  the revision written, or null when nothing changed. */
export function syncSharedGraphOnce(): number | null {
	if (isGuestMode()) return null;
	const revision = graphRevision();
	if (revision === singleton.lastRevision) return null;
	const payload = {
		revision,
		writtenAt: new Date().toISOString(),
		snapshot: graphView(),
	};
	fs.mkdirSync(path.dirname(SHARED_SNAPSHOT_FILE), { recursive: true });
	const tmp = `${SHARED_SNAPSHOT_FILE}.tmp-${process.pid}`;
	fs.writeFileSync(tmp, JSON.stringify(payload), "utf-8");
	fs.renameSync(tmp, SHARED_SNAPSHOT_FILE);
	singleton.lastRevision = revision;
	return revision;
}

/** Start the 60 s exporter (idempotent; the timer is unref'd so it never
 *  holds the process open). One immediate pass so the file exists within a
 *  boot even before the first interval tick. */
export function startSharedGraphSync(): void {
	if (singleton.timer !== null || isGuestMode()) return;
	try {
		syncSharedGraphOnce();
	} catch (err) {
		console.error("[shared-graph] first export failed:", err);
	}
	const timer = setInterval(() => {
		try {
			syncSharedGraphOnce();
		} catch (err) {
			// A transient failure just waits a tick — the revision is only
			// stamped after a successful write, so the next pass retries.
			console.error("[shared-graph] export failed (retrying next tick):", err);
		}
	}, SHARED_GRAPH_SYNC_MS);
	if (typeof timer.unref === "function") timer.unref();
	singleton.timer = timer;
}
