/**
 * GET/PATCH/DELETE /api/waffle/personal/items/:id (migration 4).
 *
 * `GET` returns `{ item, events }` (events newest first, default 50,
 * `?limit` 1..200). `PATCH` applies a partial patch; `Idempotency-Key` is
 * optional. `DELETE` removes the item and its check-ins and ack-ed stale
 * notifications — 204, like a REST collection member. A missing id is 404 on
 * every method.
 */
import {
	deletePersonalItem,
	getPersonalItem,
	listPersonalEvents,
	updatePersonalItem,
	type PersonalItemPatch,
} from "@/src/server";
import {
	badRequest,
	deviceIdOf,
	failure,
	jsonBody,
	optionalIdempotencyKey,
	queryInt,
	readBoolean,
	readNumber,
	readNumberOrNull,
	readString,
} from "../../_shared.ts";

export const dynamic = "force-dynamic";

export async function GET(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const item = getPersonalItem(id);
		if (item === null) return Response.json({ error: "personal item not found" }, { status: 404 });
		const limit = queryInt(new URL(req.url), "limit");
		return Response.json({
			item,
			events: listPersonalEvents(id, limit === undefined ? 50 : Math.min(limit, 200)),
		});
	} catch (error) {
		return failure("GET /api/waffle/personal/items/[id]", error);
	}
}

export async function PATCH(
	req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		const body = await jsonBody(req);
		const patch: PersonalItemPatch = {};
		const name = readString(body, "name");
		if (name !== undefined) patch.name = name;
		const note = readString(body, "note");
		if (note !== undefined) patch.note = note;
		const kind = readString(body, "kind");
		if (kind !== undefined) {
			if (kind !== "elapsed" && kind !== "periodic") {
				return badRequest('kind must be "elapsed" or "periodic"');
			}
			patch.kind = kind;
		}
		const intervalDays = readNumberOrNull(body, "intervalDays");
		if (intervalDays !== undefined) patch.intervalDays = intervalDays;
		const remind = readBoolean(body, "remind");
		if (remind !== undefined) patch.remind = remind;
		const remindHour = readNumber(body, "remindHour");
		if (remindHour !== undefined) patch.remindHour = remindHour;
		const archived = readBoolean(body, "archived");
		if (archived !== undefined) patch.archived = archived;

		const deviceId = deviceIdOf(req);
		const idempotencyKey = optionalIdempotencyKey(req);
		return Response.json(
			updatePersonalItem(id, patch, {
				...(deviceId === undefined ? {} : { deviceId }),
				...(idempotencyKey === undefined ? {} : { idempotencyKey }),
			}),
		);
	} catch (error) {
		return failure("PATCH /api/waffle/personal/items/[id]", error);
	}
}

export async function DELETE(
	_req: Request,
	{ params }: { params: Promise<{ id: string }> },
): Promise<Response> {
	const { id } = await params;
	try {
		deletePersonalItem(id);
		return new Response(null, { status: 204 });
	} catch (error) {
		return failure("DELETE /api/waffle/personal/items/[id]", error);
	}
}
