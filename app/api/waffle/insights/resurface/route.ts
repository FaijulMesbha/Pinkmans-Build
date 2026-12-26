/**
 * GET /api/waffle/insights/resurface — the candidate pool the Today card
 * picks from (segment 16, design §8.3 RESURFACED).
 *
 * At most 200 old, unarchived entries plus this week's task titles: the
 * client owns the deterministic ranking (`pickResurfaced`) and the 14-day
 * local "already shown" log, so this route stays one cheap read. When
 * Settings → Waffle turns the card off the feed answers `enabled: false`
 * with an empty pool.
 */
import { WAFFLE_TIME_ZONE, resurfaceFeed } from "@/src/server";
import { failure } from "../../tasks/_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
	try {
		return Response.json(resurfaceFeed(new Date(), WAFFLE_TIME_ZONE));
	} catch (error) {
		return failure("GET /api/waffle/insights/resurface", error);
	}
}
