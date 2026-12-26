/**
 * GET   /api/waffle/insights/settings — the resolved Waffle settings block.
 * PATCH /api/waffle/insights/settings — Settings → Waffle's six keys.
 *
 * The `waffle` settings section is owned by segment 02 and its write verb
 * (`PUT /api/settings/[section]`) is not a registered section, so — exactly
 * like the Calendar section's `PATCH /api/waffle/calendar/settings` — the
 * section writes its own keys through the one settings record here. The
 * record stays a delta: Google, ML and cloud-assist keys ride through
 * untouched. Recorded as a wave deviation in the segment file.
 *
 * Settings are a replace-whole record like every other section write, so
 * this is naturally idempotent: it does not take an `Idempotency-Key`
 * (the generic `/api/settings/[section]` PUT does not either). A bad shape
 * is a 400; nothing is written on a refusal.
 */
import {
	waffleSettings,
	waffleSettingsPatchFrom,
	updateWaffleSettings,
} from "@/src/server";
import { failure, jsonBody } from "../../tasks/_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
	try {
		return Response.json(waffleSettings());
	} catch (error) {
		return failure("GET /api/waffle/insights/settings", error);
	}
}

export async function PATCH(req: Request): Promise<Response> {
	try {
		const body = await jsonBody(req);
		return Response.json(updateWaffleSettings(waffleSettingsPatchFrom(body)));
	} catch (error) {
		return failure("PATCH /api/waffle/insights/settings", error);
	}
}
