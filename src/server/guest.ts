/**
 * GUEST MODE (guest-session wave, 2026-11-03) — the SECOND app process's
 * posture.
 *
 * The owner's isolation story is PROCESS isolation, not code paths: a
 * guest device's traffic is proxied by the remote listener to a separate
 * Next process (LH_GUEST_PORT) running the SAME build with its OWN data
 * dir (LH_DATA_DIR=…/data-guest), the SHARED auth file (LH_AUTH_FILE — the
 * guest spends the owner's keys without ever seeing them). Every store — chats, graph
 * ledgers, the waffle SQLite db, settings — resolves under that data dir,
 * so owner material is structurally unreachable from guest code paths:
 * there is no flag to forget, the directories simply differ.
 *
 * What guest mode ADDS on top (this module):
 *   - LH_GUEST_MODE=1 → the pruned LearnHarness menu, the guest badge,
 *     forced-off remote listener (never a second listener on this host),
 *     and hard refusals on the few surfaces that WOULD cross the
 *     isolation boundary: /api/keys (it reads the shared auth file —
 *     masked, but still the owner's key metadata).
 *   - LH_SHARED_GRAPH_FILE → the owner-side export (shared-graph.ts);
 *     GET /api/graph?source=shared serves it read-only. Read via a
 *     globalThis mtime cache — routes are bundled once per chunk graph
 *     (the remote-access singleton law), and re-parsing a multi-hundred-KB
 *     snapshot on every poll would be waste.
 */
import * as fs from "node:fs";
import type { GraphSnapshot } from "../core/contracts.ts";

/** True when THIS process is the guest app (LH_GUEST_MODE=1). */
export function isGuestMode(): boolean {
	return process.env.LH_GUEST_MODE === "1";
}

/** The owner-side export this process mirrors (LH_SHARED_GRAPH_FILE).
 *  Null when unset — the shared view is then simply unavailable. */
function sharedGraphFile(): string | null {
	const raw = process.env.LH_SHARED_GRAPH_FILE?.trim();
	return raw ? raw : null;
}

interface SharedGraphGlobals {
	cache: { file: string; mtimeMs: number; payload: { snapshot: GraphSnapshot; writtenAt: string; revision: number } } | null;
}
const globals = globalThis as { __lhGuestSharedGraph?: SharedGraphGlobals };
const singleton: SharedGraphGlobals = (globals.__lhGuestSharedGraph ??= { cache: null });

/** Read the owner's exported snapshot, mtime-cached (one stat per request;
 *  a re-parse only when the owner actually re-exported). Returns null when
 *  the mirror is not configured or the file is absent/corrupt — the route
 *  maps that to a 404 with a clear error. */
export function readSharedGraph(): { snapshot: GraphSnapshot; writtenAt: string; revision: number } | null {
	const file = sharedGraphFile();
	if (!file) return null;
	try {
		const mtimeMs = fs.statSync(file).mtimeMs;
		if (singleton.cache !== null && singleton.cache.file === file && singleton.cache.mtimeMs === mtimeMs) {
			return singleton.cache.payload;
		}
		const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf-8"));
		if (
			typeof parsed !== "object" || parsed === null ||
			typeof (parsed as { revision?: unknown }).revision !== "number" ||
			typeof (parsed as { snapshot?: unknown }).snapshot !== "object"
		) {
			return null;
		}
		const record = parsed as { revision: number; writtenAt?: string; snapshot: GraphSnapshot };
		const payload = { snapshot: record.snapshot, writtenAt: record.writtenAt ?? "", revision: record.revision };
		singleton.cache = { file, mtimeMs, payload };
		return payload;
	} catch {
		return null;
	}
}
