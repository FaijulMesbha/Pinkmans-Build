/**
 * GET/POST /api/waffle/reminders (design §13, brief 09.4).
 *
 * POST requires `Idempotency-Key`. `taskId` + `kind` are required; each kind
 * insists on its own field (absolute → triggerAt, relative → offsetMin,
 * recurring → rrule, location → latitude + longitude) — the store answers 400
 * with the message. `next_fire_at` is computed by the store on every write.
 */
import { createReminder, listReminders, type CreateReminderInput } from "@/src/server";
import {
	badRequest,
	deviceIdOf,
	failure,
	jsonBody,
	queryBool,
	queryString,
	requireIdempotencyKey,
} from "../tasks/_shared.ts";

export const dynamic = "force-dynamic";

const KINDS = new Set(["absolute", "relative", "recurring", "location"]);

export async function POST(req: Request): Promise<Response> {
	try {
		const idempotencyKey = requireIdempotencyKey(req);
		const body = await jsonBody(req);
		const taskId = body.taskId;
		if (typeof taskId !== "string" || taskId === "") {
			return badRequest("taskId must be a non-empty string");
		}
		const kind = body.kind;
		if (typeof kind !== "string" || !KINDS.has(kind)) {
			return badRequest('kind must be "absolute", "relative", "recurring" or "location"');
		}

		const input: CreateReminderInput = {
			taskId,
			kind: kind as CreateReminderInput["kind"],
			idempotencyKey,
		};
		for (const key of ["triggerAt", "rrule", "rruleDtstart", "placeLabel"] as const) {
			if (!Object.hasOwn(body, key)) continue;
			const value = body[key];
			if (value !== null && typeof value !== "string") {
				return badRequest(`${key} must be a string or null`);
			}
			if (typeof value === "string") input[key] = value;
		}
		if (Object.hasOwn(body, "offsetMin")) {
			if (body.offsetMin !== null && typeof body.offsetMin !== "number") {
				return badRequest("offsetMin must be a number or null");
			}
			if (typeof body.offsetMin === "number") input.offsetMin = body.offsetMin;
		}
		for (const key of ["latitude", "longitude"] as const) {
			if (!Object.hasOwn(body, key)) continue;
			if (typeof body[key] !== "number") return badRequest(`${key} must be a number`);
			input[key] = body[key] as number;
		}
		if (Object.hasOwn(body, "radiusM")) {
			if (body.radiusM !== null && typeof body.radiusM !== "number") {
				return badRequest("radiusM must be a number or null");
			}
			if (typeof body.radiusM === "number") input.radiusM = body.radiusM;
		}
		if (Object.hasOwn(body, "enabled")) {
			if (typeof body.enabled !== "boolean") return badRequest("enabled must be a boolean");
			input.enabled = body.enabled;
		}
		const deviceId = deviceIdOf(req);
		if (deviceId !== undefined) input.deviceId = deviceId;
		return Response.json(createReminder(input));
	} catch (error) {
		return failure("POST /api/waffle/reminders", error);
	}
}

export async function GET(req: Request): Promise<Response> {
	const url = new URL(req.url);
	try {
		const taskId = queryString(url, "task");
		const enabled = queryBool(url, "enabled");
		return Response.json(
			listReminders({
				...(taskId === undefined ? {} : { taskId }),
				...(enabled === undefined ? {} : { enabled }),
			}),
		);
	} catch (error) {
		return failure("GET /api/waffle/reminders", error);
	}
}
