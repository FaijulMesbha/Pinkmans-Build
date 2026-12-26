/**
 * Waffle core — identifiers and manual ordering (design §7.2 `id TEXT`,
 * `order_key TEXT NOT NULL`).
 *
 * `newId` is a time-ordered base32 id: ten characters of millisecond
 * time followed by ten characters of randomness. The time prefix is
 * fixed-width over an ASCII-ordered alphabet, so plain string comparison
 * (`ORDER BY id`) is creation-time order — cursors in segment 05 depend
 * on exactly that. Randomness is injected so tests can be deterministic;
 * it is never used for ordering.
 *
 * `orderKey` is fractional indexing: a string that sorts between two
 * neighbours and always leaves room, without renumbering the list. Keys
 * are digit strings over an ASCII-ordered alphabet, never ending in the
 * lowest digit (that invariant is what guarantees a midpoint always
 * exists). Pure: no clock, no randomness beyond the injected/default
 * `Math.random`, no IO.
 */

/** Crockford base32 — ASCII-ordered, so `a < b` in bytes means `a < b` in time. */
const ID_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ID_BASE = ID_ALPHABET.length;
/** 10 × 5 bits = 2^50 ms ≈ 35 700 years of headroom. */
const TIME_CHARS = 10;
/** 10 × 5 bits of randomness — collision-free in practice. */
const RANDOM_CHARS = 10;

/** Fractional-index alphabet: ASCII-ordered digits then lowercase letters. */
const ORDER_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const ORDER_BASE = ORDER_ALPHABET.length;
/** A key may never end on the lowest digit, or no key could sort before it. */
const LOWEST = ORDER_ALPHABET.charAt(0);

function digitCount(rand: () => number, base: number): number {
	const r = rand();
	const clamped = Number.isFinite(r) ? Math.min(Math.max(r, 0), 1 - Number.EPSILON) : 0;
	const n = Math.floor(clamped * base);
	return n >= base ? base - 1 : n;
}

/**
 * A sortable id for a record created at `now` (milliseconds since the
 * epoch). Two ids created at different times always compare in time
 * order; ids created in the same millisecond compare by their random
 * suffix.
 */
export function newId(now: number, rand: () => number = Math.random): string {
	const ms = Math.floor(now);
	if (!Number.isSafeInteger(ms) || ms < 0) {
		throw new Error(`newId: now must be a non-negative integer, received ${now}`);
	}
	let rest = ms;
	let time = "";
	for (let i = 0; i < TIME_CHARS; i++) {
		time = ID_ALPHABET.charAt(rest % ID_BASE) + time;
		rest = Math.floor(rest / ID_BASE);
	}
	if (rest > 0) {
		throw new Error(`newId: ${now} does not fit in ${TIME_CHARS} base32 characters`);
	}
	let suffix = "";
	for (let i = 0; i < RANDOM_CHARS; i++) {
		suffix += ID_ALPHABET.charAt(digitCount(rand, ID_BASE));
	}
	return time + suffix;
}

/** Digit value in the order alphabet, or -1 for "off the end". */
function digitValue(ch: string): number {
	return ORDER_ALPHABET.indexOf(ch);
}

/**
 * A key strictly between `a` (exclusive) and `b` (exclusive); `null`
 * means "no bound on that side". The returned key satisfies
 * `a < key < b` whenever both bounds are given.
 */
function midpoint(a: string, b: string | null): string {
	if (b !== null && !(a < b)) {
		throw new Error(`orderKey: the lower bound ${JSON.stringify(a)} is not below ${JSON.stringify(b)}`);
	}
	if (a.endsWith(LOWEST) || (b !== null && b.endsWith(LOWEST))) {
		throw new Error("orderKey: a key may not end in the lowest digit");
	}
	let prefix = "";
	for (let i = 0; ; i++) {
		// -1 means "the lower bound is exhausted here" (anything is above it);
		// ORDER_BASE means "the upper bound is exhausted here" (anything fits).
		const lo = i < a.length ? digitValue(a.charAt(i)) : -1;
		const hi = b !== null && i < b.length ? digitValue(b.charAt(i)) : ORDER_BASE;
		if (hi - lo > 1) {
			const mid = Math.floor((lo + hi) / 2);
			// `mid === 0` is only reachable from a null lower bound and a '1'
			// upper digit; a trailing '0' is not a legal key, so pad it with a
			// mid-range digit — still below the '1' upper bound.
			if (mid === 0) {
				return prefix + LOWEST + midpoint("", null);
			}
			return prefix + ORDER_ALPHABET.charAt(mid);
		}
		// hi === lo + 1: the digits are adjacent, so descend into the lower one.
		if (lo === -1) {
			// `a` is exhausted and `b`'s digit here is '0'. `b` cannot end on
			// that digit, so it has a remainder: take `prefix + '0'` and find a
			// key inside the remainder.
			const rest = b === null ? "" : b.slice(i + 1);
			return prefix + LOWEST + midpoint("", rest);
		}
		prefix += ORDER_ALPHABET.charAt(lo);
	}
}

/**
 * A manual-order key for a row inserted immediately after `a` and
 * immediately before `b`. Pass `null` on both sides for a new list (the
 * key lands in the middle of the space, so later inserts on either side
 * stay cheap).
 */
export function orderKey(a: string | null, b: string | null): string {
	if (a === "") {
		a = null;
	}
	if (b === "") {
		b = null;
	}
	if (a !== null && b !== null && !(a < b)) {
		throw new Error(`orderKey: ${JSON.stringify(a)} is not before ${JSON.stringify(b)}`);
	}
	if (a === null && b === null) {
		// A random middle key: first digit in the middle band, then randomness
		// that never ends on the lowest digit.
		const first = 7 + Math.floor(Math.random() * (ORDER_BASE - 14));
		let key = ORDER_ALPHABET.charAt(first);
		for (let i = 0; i < 3; i++) {
			key += ORDER_ALPHABET.charAt(1 + Math.floor(Math.random() * (ORDER_BASE - 1)));
		}
		return key;
	}
	return midpoint(a ?? "", b);
}
