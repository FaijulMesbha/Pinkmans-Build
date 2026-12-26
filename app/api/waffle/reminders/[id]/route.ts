/**
 * GET/PATCH/DELETE /api/waffle/reminders/:id (design §13, brief 09.4).
 *
 * Any patch recomputes `next_fire_at` (a disabled reminder has none). A
 * reminder that does not exist is 404 on every method.
 */
import { deleteReminder, getReminder, updateReminder, type ReminderPatch } from "@/src/server";
import { badRequest, failure, jsonBody } from "../../tasks/_shared.ts";

export const dynamic = "force-dynamic";

const KINDS = new Set(["absolute", "relative", "recurring", "location"]);

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	const reminder = getReminder(id);
	if (reminder === null) return Response.json({ error: "reminder not found" }, { status: 404 });
	return Response.json(reminder);
}

export async function PATCH(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const body = await jsonBody(req);
		const patch: ReminderPatch = {};
		if (Object.hasOwn(body, "kind")) {
			if (typeof body.kind !== "string" || !KINDS.has(body.kind)) {
				return badRequest('kind must be "absolute", "relative", "recurring" or "location"');
			}
			patch.kind = body.kind as ReminderPatch["kind"];
		}
		for (const key of ["triggerAt", "rrule", "rruleDtstart", "placeLabel", "snoozedUntil"] as const) {
			if (!Object.hasOwn(body, key)) continue;
			const value = body[key];
			if (value !== null && typeof value !== "string") {
				return badRequest(`${key} must be a string or null`);
			}
			patch[key] = value as string | null;
		}
		for (const key of ["offsetMin", "radiusM"] as const) {
			if (!Object.hasOwn(body, key)) continue;
			if (body[key] !== null && typeof body[key] !== "number") {
				return badRequest(`${key} must be a number or null`);
			}
			patch[key] = body[key] as number | null;
		}
		for (const key of ["latitude", "longitude"] as const) {
			if (!Object.hasOwn(body, key)) continue;
			if (body[key] !== null && typeof body[key] !== "number") {
				return badRequest(`${key} must be a number or null`);
			}
			patch[key] = body[key] as number | null;
		}
		if (Object.hasOwn(body, "enabled")) {
			if (typeof body.enabled !== "boolean") return badRequest("enabled must be a boolean");
			patch.enabled = body.enabled;
		}
		return Response.json(updateReminder(id, patch));
	} catch (error) {
		return failure("PATCH /api/waffle/reminders/[id]", error);
	}
}

export async function DELETE(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		deleteReminder(id);
		return Response.json({ ok: true });
	} catch (error) {
		return failure("DELETE /api/waffle/reminders/[id]", error);
	}
}
