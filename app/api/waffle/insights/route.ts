/**
 * GET /api/waffle/insights — the "This week" numbers (segment 16, design
 * §8.4 V9). Read-only, no idempotency key: the route takes no input and
 * composes exactly one store read (`weekStats`). The clock and the timezone
 * are the server's, like every other Waffle read.
 */
import { WAFFLE_TIME_ZONE, weekStats } from "@/src/server";
import { failure } from "../tasks/_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
	try {
		return Response.json(weekStats(new Date(), WAFFLE_TIME_ZONE));
	} catch (error) {
		return failure("GET /api/waffle/insights", error);
	}
}
