/**
 * Shared HTTP plumbing for the personal-tracker routes.
 *
 * Thin by law: these helpers only parse the request and map store errors to
 * statuses. SQL, transactions and events live in
 * `src/server/waffle/personal.ts`. The task engine already owns the same
 * helpers, so this file re-exports them and adds the one reader it lacks.
 */

export {
	badRequest,
	failure,
	jsonBody,
	requireIdempotencyKey,
	deviceIdOf,
	readString,
	readNullableString,
	readBoolean,
	readNumberOrNull,
	queryBool,
	queryInt,
} from "../tasks/_shared.ts";

import { WaffleValidationError } from "@/src/server";

/** A numeric field; a wrong type is the store vocabulary's 400. */
export function readNumber(body: Record<string, unknown>, key: string): number | undefined {
	if (!Object.hasOwn(body, key)) return undefined;
	const value = body[key];
	if (typeof value !== "number") throw new WaffleValidationError(`${key} must be a number`);
	return value;
}

/** PATCH accepts an optional key; a blank header is the same as absent. */
export function optionalIdempotencyKey(req: Request): string | undefined {
	const key = req.headers.get("idempotency-key")?.trim() ?? "";
	return key === "" ? undefined : key;
}
