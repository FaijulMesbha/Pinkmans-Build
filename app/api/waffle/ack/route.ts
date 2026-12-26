/**
 * POST /api/waffle/ack (design §13, brief 11.3).
 *
 * The phone's action on one notification: `{ notificationId, action, at? }`
 * where action is `complete`, `snooze` or `dismiss`. Idempotent by
 * notification id; an optional `Idempotency-Key` (scoped by the listener's
 * `x-lh-device-id`) replays the first result without touching state, so an
 * action queued offline can drain safely.
 *
 * REMOTE DOOR: the listener proxies this POST verbatim and supplies the
 * device identity; the route itself never touches SQL.
 */
import { ACK_ACTIONS, ack, type AckAction } from "@/src/server";
import {
	badRequest,
	deviceIdOf,
	failure,
	jsonBody,
	readNullableString,
	readString,
} from "../tasks/_shared.ts";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
	try {
		const body = await jsonBody(req);
		const notificationId = readString(body, "notificationId");
		if (notificationId === undefined || notificationId === "") {
			return badRequest("notificationId must be a non-empty string");
		}
		const action = readString(body, "action");
		if (action === undefined || !(ACK_ACTIONS as readonly string[]).includes(action)) {
			return badRequest('action must be "complete", "snooze" or "dismiss"');
		}
		const at = readNullableString(body, "at");
		const idempotencyKey = req.headers.get("idempotency-key")?.trim() || undefined;
		const deviceId = deviceIdOf(req);

		return Response.json(
			ack({
				notificationId,
				action: action as AckAction,
				...(at === undefined ? {} : { at }),
				...(idempotencyKey === undefined ? {} : { idempotencyKey }),
				...(deviceId === undefined ? {} : { deviceId }),
			}),
		);
	} catch (error) {
		return failure("POST /api/waffle/ack", error);
	}
}
