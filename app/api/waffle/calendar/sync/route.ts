/**
 * POST /api/waffle/calendar/sync (design §13, brief 12.5).
 *
 * Force both directions once: flush the coalesced local writes, then poll
 * Google. Returns the poll's counts plus the fresh status, so the Settings
 * section can render "last sync" without a second request. A connection
 * that is not set up is not an error: counts are zero and the state says
 * disconnected.
 */
import { flushGcalQueue, gcalState, gcalStatusReport, pollGcal } from "@/src/server";
import { failure } from "../../tasks/_shared.ts";

export const dynamic = "force-dynamic";

export async function POST(): Promise<Response> {
	try {
		const before = gcalState();
		if (before.calendarId === null) {
			const report = gcalStatusReport();
			return Response.json({ applied: 0, conflicts: 0, ...report });
		}
		await flushGcalQueue();
		const counts = await pollGcal();
		const report = gcalStatusReport();
		return Response.json({ applied: counts.applied, conflicts: counts.conflicts, ...report });
	} catch (error) {
		const report = gcalStatusReport();
		const message = report.error ?? "Google Calendar sync failed";
		console.error("[waffle gcal] forced sync failed:", message);
		return Response.json({ applied: 0, conflicts: 0, ...report, error: message }, { status: 502 });
	}
}
