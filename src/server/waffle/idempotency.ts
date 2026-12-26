/**
 * IDEMPOTENT WRITES (segment 05, design §8.1 step 2, plan 05.1).
 *
 * Every write route accepts an `Idempotency-Key`. The applied keys live in
 * the `client_ops` table (design §7.2), INSIDE the same transaction as the
 * rows the write produced: either the write and its record commit together
 * or neither does, so a retry can never observe a half-applied operation
 * and can never duplicate one. This is the whole reason a phone that
 * captured while the host was unreachable can drain its outbox safely.
 *
 * KEYS ARE SCOPED PER DEVICE. `client_ops.idempotency_key` is the PRIMARY
 * KEY, so the stored value is the composite `${deviceId}\0${key}` — two
 * devices that happen to pick the same key (a timestamp, a short uuid)
 * must not shadow each other. The device id itself is kept in its own
 * column for auditing.
 *
 * THE PAYLOAD FINGERPRINT is optional: a caller that can fingerprint its
 * request (segment 05's capture: text + chip + source) passes a hash, and a
 * replay of the SAME key with a DIFFERENT payload is a 409
 * (`IdempotencyConflictError`) instead of silently returning the first
 * result. A caller that does not pass one keeps the plain "first result
 * wins" contract of the brief's three-argument signature.
 *
 * The stored `result` column is a JSON envelope `{ hash, result }`, so the
 * fingerprint travels with the result and the whole record is written by
 * the write transaction itself.
 */

import { createHash } from "node:crypto";
import { waffleDb, withTx } from "./db.ts";

/** A key was replayed with a different payload. Routes map this to 409. */
export class IdempotencyConflictError extends Error {
	readonly status = 409;

	constructor(key: string) {
		super(`Idempotency-Key ${JSON.stringify(key)} was already used with a different payload`);
		this.name = "IdempotencyConflictError";
	}
}

/** What `client_ops.result` stores. */
interface StoredOperation {
	/** Fingerprint of the request payload; "" when the caller passed none. */
	hash: string;
	/** The exact value the first call returned (JSON round-tripped). */
	result: unknown;
}

/** The composite primary key: one namespace per device (see module doc). */
function scopedKey(key: string, deviceId: string | null): string {
	return `${deviceId ?? ""}\u0000${key}`;
}

/** A stable fingerprint for a request payload. */
export function requestFingerprint(payload: unknown): string {
	return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/**
 * Run `fn` at most once per (device, key). On the first call the result is
 * produced inside one transaction, stored in `client_ops`, and returned.
 * On a replay the stored result is returned and `fn` is NOT called — so a
 * replay writes nothing and emits no event.
 *
 * `requestHash` (additive, optional — the brief's signature stays valid) is
 * the payload fingerprint: when given, a replay whose fingerprint differs
 * throws `IdempotencyConflictError` (409) instead of returning the first
 * result.
 */
export function applyIdempotent<T>(
	key: string,
	deviceId: string | null,
	fn: () => T,
	requestHash = "",
): T {
	const db = waffleDb();
	const stored = db
		.prepare("SELECT result FROM client_ops WHERE idempotency_key = ?")
		.get(scopedKey(key, deviceId)) as { result: string } | undefined;

	if (stored !== undefined) {
		const op = JSON.parse(stored.result) as StoredOperation;
		if (requestHash !== "" && op.hash !== requestHash) {
			throw new IdempotencyConflictError(key);
		}
		return op.result as T;
	}

	return withTx(db, () => {
		const result = fn();
		db.prepare(
			"INSERT INTO client_ops (idempotency_key, device_id, applied_at, result) VALUES (?, ?, ?, ?)",
		).run(
			scopedKey(key, deviceId),
			deviceId,
			new Date().toISOString(),
			JSON.stringify({ hash: requestHash, result } satisfies StoredOperation),
		);
		return result;
	});
}
