/**
 * GET /api/extraction-log — the extraction journal's read seam (waffle
 * fork, docs/waffle.md #15). `?since=<seq>` returns only newer lines
 * (the panel's incremental poll after each activity-changed poke);
 * without it, the last EXTRACTION_LOG_TAIL lines (the open-snapshot).
 * Read-only composition over the pure core journal, exactly like
 * /api/activity composes the registries — the desktop gate wraps every
 * /api route, so the journal is never exposed beyond the app's own
 * windows (and the M3 remote-access proxy's device doors).
 */
import { readExtractionLog } from "@/src/core";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	const sinceParam = new URL(req.url).searchParams.get("since");
	if (sinceParam === null) return Response.json(readExtractionLog());
	const since = Number.parseInt(sinceParam, 10);
	if (!Number.isInteger(since) || since < 0) {
		return Response.json({ error: "since must be a non-negative integer" }, { status: 400 });
	}
	return Response.json(readExtractionLog(since));
}
