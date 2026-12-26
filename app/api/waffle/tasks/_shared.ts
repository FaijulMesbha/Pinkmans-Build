/**
 * Shared HTTP plumbing for the Waffle task-engine routes (segment 09, task
 * 09.5). Colocated under `tasks/` beside the handlers; Next never routes a
 * non-`route.ts` file.
 *
 * THIN BY LAW: these helpers only parse the request and map store errors to
 * statuses. All SQL, transactions, validation semantics and events live in
 * `src/server/waffle/*` — a route composes ONE store call.
 *
 * The rules every route follows (brief 09.5):
 *   POST requires `Idempotency-Key` (400 without); the device comes from the
 *   listener's `x-lh-device-id` header and scopes the key.
 *   A store `WaffleValidationError` is 400 with its message, a
 *   `WaffleNotFoundError` is 404, an idempotency conflict is 409, anything
 *   else is an opaque 500 (never SQL text to the client).
 *   A successful mutation emits exactly one `waffle-changed` — from the
 *   store, never from a route.
 */

import {
	IdempotencyConflictError,
	WaffleNotFoundError,
	WaffleValidationError,
	type TaskPatch,
} from "@/src/server";

export function badRequest(error: string): Response {
	return Response.json({ error }, { status: 400 });
}

export function failure(scope: string, error: unknown): Response {
	if (error instanceof WaffleValidationError) {
		return Response.json({ error: error.message }, { status: error.status });
	}
	if (error instanceof WaffleNotFoundError) {
		return Response.json({ error: error.message }, { status: error.status });
	}
	if (error instanceof IdempotencyConflictError) {
		return Response.json({ error: error.message }, { status: error.status });
	}
	console.error(`[waffle] ${scope} failed:`, error);
	return Response.json({ error: "internal error" }, { status: 500 });
}

export async function jsonBody(req: Request): Promise<Record<string, unknown>> {
	let parsed: unknown;
	try {
		parsed = await req.json();
	} catch {
		throw new WaffleValidationError("body must be a JSON object");
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new WaffleValidationError("body must be a JSON object");
	}
	return parsed as Record<string, unknown>;
}

/** The required POST key; a missing one is the store's 400 vocabulary. */
export function requireIdempotencyKey(req: Request): string {
	const key = req.headers.get("idempotency-key")?.trim() ?? "";
	if (key === "") throw new WaffleValidationError("Idempotency-Key header is required");
	return key;
}

export function deviceIdOf(req: Request): string | undefined {
	return req.headers.get("x-lh-device-id")?.trim() || undefined;
}

// ---------------------------------------------------------------------------
// Field readers — a wrong TYPE is a 400; the store validates the semantics.
// ---------------------------------------------------------------------------

function has(body: Record<string, unknown>, key: string): boolean {
	return Object.hasOwn(body, key);
}

export function readString(body: Record<string, unknown>, key: string): string | undefined {
	if (!has(body, key)) return undefined;
	const value = body[key];
	if (typeof value !== "string") throw new WaffleValidationError(`${key} must be a string`);
	return value;
}

export function readNullableString(
	body: Record<string, unknown>,
	key: string,
): string | null | undefined {
	if (!has(body, key)) return undefined;
	const value = body[key];
	if (value !== null && typeof value !== "string") {
		throw new WaffleValidationError(`${key} must be a string or null`);
	}
	return value as string | null;
}

export function readBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
	if (!has(body, key)) return undefined;
	const value = body[key];
	if (typeof value !== "boolean") throw new WaffleValidationError(`${key} must be a boolean`);
	return value;
}

export function readNumberOrNull(
	body: Record<string, unknown>,
	key: string,
): number | null | undefined {
	if (!has(body, key)) return undefined;
	const value = body[key];
	if (value !== null && typeof value !== "number") {
		throw new WaffleValidationError(`${key} must be a number or null`);
	}
	return value as number | null;
}

export function readStringArray(body: Record<string, unknown>, key: string): string[] | undefined {
	if (!has(body, key)) return undefined;
	const value = body[key];
	if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
		throw new WaffleValidationError(`${key} must be an array of strings`);
	}
	return value as string[];
}

/** The writable task fields, type-checked. Unknown keys are ignored. */
export function taskPatchFrom(body: Record<string, unknown>): TaskPatch {
	const patch: TaskPatch = {};
	const title = readString(body, "title");
	if (title !== undefined) patch.title = title;
	const notes = readString(body, "notes");
	if (notes !== undefined) patch.notes = notes;
	const projectId = readNullableString(body, "projectId");
	if (projectId !== undefined) patch.projectId = projectId;
	const sectionId = readNullableString(body, "sectionId");
	if (sectionId !== undefined) patch.sectionId = sectionId;
	const dueAt = readNullableString(body, "dueAt");
	if (dueAt !== undefined) patch.dueAt = dueAt;
	const dueHasTime = readBoolean(body, "dueHasTime");
	if (dueHasTime !== undefined) patch.dueHasTime = dueHasTime;
	const dueTimezone = readNullableString(body, "dueTimezone");
	if (dueTimezone !== undefined) patch.dueTimezone = dueTimezone;
	const deadlineAt = readNullableString(body, "deadlineAt");
	if (deadlineAt !== undefined) patch.deadlineAt = deadlineAt;
	const durationMin = readNumberOrNull(body, "durationMin");
	if (durationMin !== undefined) patch.durationMin = durationMin;
	const priority = readNumberOrNull(body, "priority");
	if (priority !== undefined && priority !== null) patch.priority = priority as TaskPatch["priority"];
	const recurrenceRule = readNullableString(body, "recurrenceRule");
	if (recurrenceRule !== undefined) patch.recurrenceRule = recurrenceRule;
	const recurrenceMode = readNullableString(body, "recurrenceMode");
	if (recurrenceMode !== undefined) {
		if (recurrenceMode !== null && recurrenceMode !== "fixed" && recurrenceMode !== "completion") {
			throw new WaffleValidationError('recurrenceMode must be "fixed", "completion" or null');
		}
		patch.recurrenceMode = recurrenceMode;
	}
	const recurrenceDtstart = readNullableString(body, "recurrenceDtstart");
	if (recurrenceDtstart !== undefined) patch.recurrenceDtstart = recurrenceDtstart;
	const uncompletable = readBoolean(body, "uncompletable");
	if (uncompletable !== undefined) patch.uncompletable = uncompletable;
	const labelIds = readStringArray(body, "labelIds");
	if (labelIds !== undefined) patch.labelIds = labelIds;
	return patch;
}

/** Query-string helpers — `null` when absent, 400 on a bad number. */
export function queryString(url: URL, key: string): string | undefined {
	const value = url.searchParams.get(key);
	return value === null || value === "" ? undefined : value;
}

export function queryInt(url: URL, key: string): number | undefined {
	const raw = url.searchParams.get(key);
	if (raw === null) return undefined;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 1) {
		throw new WaffleValidationError(`${key} must be a positive integer`);
	}
	return value;
}

export function queryBool(url: URL, key: string): boolean | undefined {
	const raw = url.searchParams.get(key);
	if (raw === null) return undefined;
	if (raw === "1" || raw === "true") return true;
	if (raw === "0" || raw === "false") return false;
	throw new WaffleValidationError(`${key} must be 1/0 or true/false`);
}
