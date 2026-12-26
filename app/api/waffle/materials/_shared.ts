/**
 * Shared HTTP plumbing for the material routes (segment 23, task 23.4).
 * Colocated under `materials/` beside the handlers; Next never routes a
 * non-`route.ts` file.
 *
 * THIN BY LAW: these helpers only parse the request and map store errors to
 * statuses. Upload validation (60 MB cap, MIME allowlist, course
 * existence, parse state) lives in `src/server/waffle/materials.ts`, so the
 * wire and a direct store caller get the same refusals.
 *
 * The base readers/error map are the task routes' (segment 09); the map is
 * extended here with the two material-specific refusals — 415 for a type
 * `parseSource` cannot read, 413 for bytes over the cap.
 */

import {
	IdempotencyConflictError,
	MaterialSizeError,
	MaterialTypeError,
	WaffleNotFoundError,
	WaffleValidationError,
} from "@/src/server";

export {
	badRequest,
	deviceIdOf,
	queryString,
	requireIdempotencyKey,
	jsonBody,
} from "../tasks/_shared.ts";

/** Store error → status. Anything untyped is an opaque 500 (never SQL text
 *  or a filesystem path to the client). */
export function failure(scope: string, error: unknown): Response {
	if (
		error instanceof MaterialTypeError ||
		error instanceof MaterialSizeError ||
		error instanceof WaffleValidationError ||
		error instanceof WaffleNotFoundError ||
		error instanceof IdempotencyConflictError
	) {
		return Response.json({ error: error.message }, { status: error.status });
	}
	console.error(`[waffle] ${scope} failed:`, error);
	return Response.json({ error: "internal error" }, { status: 500 });
}
