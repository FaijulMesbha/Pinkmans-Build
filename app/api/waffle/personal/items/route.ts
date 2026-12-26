/**
 * POST /api/waffle/personal/items — create one personal item.
 *
 * `Idempotency-Key` is required; the device header scopes it. The store owns
 * validation, the reminder cache and the one activity row.
 */
import { createPersonalItem, type CreatePersonalItemInput } from "@/src/server";
import {
	badRequest,
	deviceIdOf,
	failure,
	jsonBody,
	readBoolean,
	readNumber,
	readString,
	requireIdempotencyKey,
} from "../_shared.ts";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const name = body.name;
		if (typeof name !== "string" || name.trim() === "") {
			return badRequest("name must be a non-empty string");
		}
		const kind = readString(body, "kind");
		if (kind !== "elapsed" && kind !== "periodic") {
			return badRequest('kind must be "elapsed" or "periodic"');
		}
		const input: CreatePersonalItemInput = { name, kind, idempotencyKey };
		const intervalDays = body.intervalDays;
		if (intervalDays !== undefined) {
			if (intervalDays !== null && typeof intervalDays !== "number") {
				return badRequest("intervalDays must be a number or null");
			}
			input.intervalDays = intervalDays as number | null;
		}
		const remind = readBoolean(body, "remind");
		if (remind !== undefined) input.remind = remind;
		const remindHour = readNumber(body, "remindHour");
		if (remindHour !== undefined) input.remindHour = remindHour;
		const note = readString(body, "note");
		if (note !== undefined) input.note = note;
		const deviceId = deviceIdOf(req);
		if (deviceId !== undefined) input.deviceId = deviceId;
		return Response.json(createPersonalItem(input));
	} catch (error) {
		return failure("POST /api/waffle/personal/items", error);
	}
}
