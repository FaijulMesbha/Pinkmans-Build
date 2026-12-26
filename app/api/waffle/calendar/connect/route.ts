/**
 * POST / DELETE /api/waffle/calendar/connect (design §13, brief 12.5).
 *
 * The body carries the service-account key's PATH — never the key itself.
 * A malformed/missing key is a 200 with `status: "error"` and a short line,
 * because that is a state the Settings section renders, not a transport
 * failure. An optional `ownerEmail` is saved first so the auth layer can
 * write the calendar's owner ACL on this connect.
 *
 * DELETE disconnects: the token and the stored key path go, the calendar
 * and the mirrored event rows stay (brief 12.1).
 *
 * Both verbs are naturally idempotent (connect reuses the calendar, delete
 * clears what is already absent); an `Idempotency-Key` is accepted and not
 * required, matching the design's "writes accept it" wording.
 */
import {
	connectServiceAccount,
	disconnectGcal,
	gcalState,
	updateGcalSettings,
} from "@/src/server";
import { badRequest, failure, jsonBody } from "../../tasks/_shared.ts";

export const dynamic = "force-dynamic";

/** The same shape the settings sanitizer accepts. */
const EMAIL = /^[^\s@]+@[^\s@]+$/;

export async function POST(req: Request): Promise<Response> {
	try {
		const body = await jsonBody(req);
		const keyPath = typeof body.keyPath === "string" ? body.keyPath.trim() : "";
		if (keyPath === "") return badRequest("keyPath is required");
		const rawEmail = body.ownerEmail;
		let ownerEmail: string | undefined;
		if (rawEmail !== undefined) {
			if (typeof rawEmail !== "string" || !EMAIL.test(rawEmail.trim())) {
				return badRequest("ownerEmail must be an email address");
			}
			ownerEmail = rawEmail.trim();
		}
		if (ownerEmail !== undefined) updateGcalSettings({ ownerEmail });
		const state = await connectServiceAccount(keyPath);
		return Response.json(state);
	} catch (error) {
		return failure("POST /api/waffle/calendar/connect", error);
	}
}

export async function DELETE(): Promise<Response> {
	try {
		disconnectGcal();
		return Response.json(gcalState());
	} catch (error) {
		return failure("DELETE /api/waffle/calendar/connect", error);
	}
}
