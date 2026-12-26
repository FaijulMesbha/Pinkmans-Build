/**
 * PATCH /api/waffle/calendar/settings (design §13 + brief 12.5).
 *
 * The two connection settings the Calendar section owns: the
 * `mirrorRemindersToGcal` toggle (design §9.2) and the owner's Gmail
 * address that `acl.insert` targets. They are written through the one
 * settings record by `updateGcalSettings`, so every other key survives.
 *
 * This route is additive to design §13's three calendar verbs: the
 * generic `PUT /api/settings/waffle` is not a registered section, and the
 * section's toggle has to write somewhere. Recorded in the segment file.
 */
import { gcalSettings, updateGcalSettings } from "@/src/server";
import { badRequest, failure, jsonBody } from "../../tasks/_shared.ts";

export const dynamic = "force-dynamic";

const EMAIL = /^[^\s@]+@[^\s@]+$/;

export async function PATCH(req: Request): Promise<Response> {
	try {
		const body = await jsonBody(req);
		const patch: { mirrorRemindersToGcal?: boolean; ownerEmail?: string | null } = {};
		if (Object.hasOwn(body, "mirrorRemindersToGcal")) {
			if (typeof body.mirrorRemindersToGcal !== "boolean") {
				return badRequest("mirrorRemindersToGcal must be a boolean");
			}
			patch.mirrorRemindersToGcal = body.mirrorRemindersToGcal;
		}
		if (Object.hasOwn(body, "ownerEmail")) {
			const ownerEmail = body.ownerEmail;
			if (ownerEmail === null) patch.ownerEmail = null;
			else if (typeof ownerEmail === "string" && EMAIL.test(ownerEmail.trim())) {
				patch.ownerEmail = ownerEmail.trim();
			} else {
				return badRequest("ownerEmail must be an email address or null");
			}
		}
		if (Object.keys(patch).length === 0) return badRequest("no calendar setting to change");
		return Response.json(updateGcalSettings(patch));
	} catch (error) {
		return failure("PATCH /api/waffle/calendar/settings", error);
	}
}

/** The current values, for a client that wants to refresh only this block. */
export async function GET(): Promise<Response> {
	try {
		return Response.json(gcalSettings());
	} catch (error) {
		return failure("GET /api/waffle/calendar/settings", error);
	}
}
