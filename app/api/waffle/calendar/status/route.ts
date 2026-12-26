/**
 * GET /api/waffle/calendar/status (design §13, brief 12.5).
 *
 * The Settings section's one read: the connection state
 * (disconnected/connected/error), the calendar id and name, the last poll,
 * the "mirror reminders" toggle, and the owner email the connect form
 * prefills. Never any key material.
 */
import { gcalStatusReport } from "@/src/server";
import { failure } from "../../tasks/_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
	try {
		return Response.json(gcalStatusReport());
	} catch (error) {
		return failure("GET /api/waffle/calendar/status", error);
	}
}
