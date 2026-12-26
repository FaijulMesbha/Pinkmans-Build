/**
 * THE CLIENT OUTBOX (segment 06, design §8.1 step 1, §11.1).
 *
 * Capture writes the thought HERE first, then tries the host. That order is
 * the whole offline promise: a dropped connection (or a drained battery in
 * the middle of a POST) can never lose the words — the queue survives a
 * reload because it lives in IndexedDB, and every op carries ONE
 * `Idempotency-Key` minted at enqueue time, so the server's `client_ops`
 * ledger turns a retry into the first result instead of a second entry
 * (design §8.1 step 2).
 *
 * PURITY: this module owns the queue mechanics only — storage is an injected
 * port (`OutboxStorage`), the transport is a callback (`drain(send)`). It
 * never imports a component, never calls fetch, and never touches
 * `indexedDB` at module scope (SSR). In tests the storage is a Map.
 *
 * ORDER IS THE CONTRACT: `drain` walks the queue oldest-first and STOPS at
 * the first transient failure — a later op must never overtake an earlier
 * one — while a permanent failure (4xx validation) is PARKED with its
 * readable message so the queue cannot spin on it forever. A parked op is
 * kept (not dropped) and reported in the drain result; it is not counted as
 * pending.
 */

import type { EntryKind } from "@/src/core";

/** One queued write. Today only captures enqueue; the shape leaves room for
 *  the phone's completion/snooze ops (segment 19 has its own queue). */
export interface OutboxOp {
	kind: "capture";
	/** Minted once at enqueue (`newOutboxKey`), never re-minted on retry. */
	idempotencyKey: string;
	text: string;
	chip: EntryKind | null;
	source?: string;
	/** ISO-8601 UTC, stamped at enqueue. */
	queuedAt: string;
}

/** What a caller hands `enqueue` — the key/timestamp are filled when absent. */
export type OutboxInput = Omit<OutboxOp, "idempotencyKey" | "queuedAt"> &
	Partial<Pick<OutboxOp, "idempotencyKey" | "queuedAt">>;

/** A permanent (4xx) failure: kept for the UI, never retried by itself. */
export interface ParkedOutboxOp extends OutboxOp {
	parkedAt: string;
	message: string;
}

/** What one send told the queue. `retry` = transient (network/5xx/429);
 *  `!ok && !retry` = permanent, park it with `message`. */
export interface OutboxSendResult {
	ok: boolean;
	retry: boolean;
	message?: string;
	/** The route's JSON body, when the caller wants it (undo needs the id). */
	result?: unknown;
}

export interface DrainResult {
	/** Ops the server confirmed in this pass. */
	sent: number;
	/** Ops still queued after this pass. */
	remaining: number;
	/** Ops parked (permanent failure) in this pass. */
	parked: number;
	/** True when the pass stopped on a transient failure — back off. */
	retrying: boolean;
	/** The last failure message, readable ("HTTP 500", "offline", …). */
	error: string | null;
}

/** The injected storage port — IndexedDB in the browser, a Map in tests. */
export interface OutboxStorage {
	get(key: string): Promise<string | null>;
	set(key: string, v: string): Promise<void>;
}

export type OutboxSender = (op: OutboxOp) => Promise<OutboxSendResult>;

/** The single queue record's key (versioned: the shape may grow). */
export const OUTBOX_STORAGE_KEY = "waffle-outbox-v1";
/** Fired on the window whenever the queue depth changes (enqueue, remove,
 *  a drain pass). The badge listens; segment 10's palette may too. */
export const OUTBOX_CHANGED_EVENT = "lh:waffle-outbox-changed";

interface OutboxState {
	version: 1;
	ops: OutboxOp[];
	parked: ParkedOutboxOp[];
}

// ---------------------------------------------------------------------------
// Keys and storage ports
// ---------------------------------------------------------------------------

/** 16 random bytes as hex, or null when the platform has no CSPRNG. */
function randomHex(bytes: number): string | null {
	const cryptoApi = (globalThis as { crypto?: Crypto }).crypto;
	if (cryptoApi === undefined || typeof cryptoApi.getRandomValues !== "function") return null;
	const buffer = new Uint8Array(bytes);
	cryptoApi.getRandomValues(buffer);
	return Array.from(buffer, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * A fresh write key. Random, never time-derived (the server's idempotency
 * ledger keys on the value, not its order).
 *
 * `crypto.randomUUID` is SECURE-CONTEXT ONLY: a device loading the host over
 * plain `http://<tailnet-ip>:3081` has no `randomUUID`, and calling it threw
 * inside a `try` whose empty `catch` turned every write (save, complete,
 * remind, duplicate) into a silent no-op. `getRandomValues` is available in
 * insecure contexts, so the fallback stays cryptographic; the last resort is
 * only for a platform with no WebCrypto at all.
 */
export function newWriteKey(): string {
	const cryptoApi = (globalThis as { crypto?: Crypto }).crypto;
	if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === "function") {
		return cryptoApi.randomUUID();
	}
	const hex = randomHex(16);
	if (hex !== null) {
		return `op_${hex}`;
	}
	return `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** The outbox's name for the same key (capture ops carry one per enqueue). */
export function newOutboxKey(): string {
	return newWriteKey();
}

/** The in-memory port: tests, and the honest fallback when a browser denies
 *  IndexedDB (private mode). `seed` rehydrates a serialized queue — the
 *  tests' simulated reload. */
export function createMemoryOutboxStorage(seed?: string | null): OutboxStorage {
	const map = new Map<string, string>();
	if (seed !== undefined && seed !== null) map.set(OUTBOX_STORAGE_KEY, seed);
	return {
		async get(key) {
			return map.get(key) ?? null;
		},
		async set(key, value) {
			map.set(key, value);
		},
	};
}

/** One key-value store in IndexedDB, opened lazily (never at module scope,
 *  so the server render never touches it). A failed open degrades to the
 *  in-memory port instead of throwing at the caller. */
function indexedDbStorage(): OutboxStorage {
	let database: Promise<IDBDatabase> | null = null;
	let fallback: OutboxStorage | null = null;

	const memory = (): OutboxStorage => (fallback ??= createMemoryOutboxStorage());

	const open = (): Promise<IDBDatabase> => {
		database ??= new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open("lh-waffle-outbox", 1);
			request.onupgradeneeded = () => request.result.createObjectStore("kv");
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error ?? new Error("indexedDB open failed"));
			request.onblocked = () => reject(new Error("indexedDB blocked"));
		});
		return database;
	};

	const run = <T>(mode: IDBTransactionMode, body: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> =>
		open().then(
			(db) =>
				new Promise<T>((resolve, reject) => {
					const tx = db.transaction("kv", mode);
					const request = body(tx.objectStore("kv"));
					request.onsuccess = () => resolve(request.result);
					request.onerror = () => reject(request.error ?? new Error("indexedDB request failed"));
				}),
		);

	return {
		async get(key) {
			try {
				const value = await run<string | undefined>("readonly", (store) => store.get(key));
				return typeof value === "string" ? value : null;
			} catch {
				return memory().get(key);
			}
		},
		async set(key, value) {
			try {
				await run("readwrite", (store) => store.put(value, key));
			} catch {
				await memory().set(key, value);
			}
		},
	};
}

let storage: OutboxStorage | null = null;

function getStorage(): OutboxStorage {
	if (storage === null) {
		try {
			storage = typeof indexedDB === "undefined" ? createMemoryOutboxStorage() : indexedDbStorage();
		} catch {
			storage = createMemoryOutboxStorage();
		}
	}
	return storage;
}

/** Swap the storage port (tests; a future device-pinned store). */
export function setOutboxStorage(next: OutboxStorage): void {
	storage = next;
	chain = Promise.resolve();
	activeDrain = null;
}

/** A clean queue for one test — memory-backed unless seeded. */
export function resetOutboxForTest(seed?: string): void {
	setOutboxStorage(createMemoryOutboxStorage(seed));
}

/** Serialize the queue through its own storage key — the reload fixture. */
export async function readOutboxRawForTest(): Promise<string | null> {
	return getStorage().get(OUTBOX_STORAGE_KEY);
}

// ---------------------------------------------------------------------------
// Serialized state + a mutex (enqueue/drain never interleave a read-modify-
// write; a drain's transport calls stay OUTSIDE the lock)
// ---------------------------------------------------------------------------

function emptyState(): OutboxState {
	return { version: 1, ops: [], parked: [] };
}

function isOp(value: unknown): value is OutboxOp {
	if (value === null || typeof value !== "object") return false;
	const op = value as Partial<OutboxOp>;
	return (
		op.kind === "capture" &&
		typeof op.idempotencyKey === "string" &&
		op.idempotencyKey !== "" &&
		typeof op.text === "string" &&
		typeof op.queuedAt === "string"
	);
}

function parseState(raw: string | null): OutboxState {
	if (raw === null || raw === "") return emptyState();
	try {
		const parsed = JSON.parse(raw) as Partial<OutboxState> | null;
		if (parsed === null || typeof parsed !== "object") return emptyState();
		const ops = Array.isArray(parsed.ops) ? parsed.ops.filter(isOp) : [];
		const parked = Array.isArray(parsed.parked)
			? parsed.parked.filter(
					(p): p is ParkedOutboxOp =>
						isOp(p) && typeof (p as ParkedOutboxOp).message === "string",
				)
			: [];
		return { version: 1, ops, parked };
	} catch {
		// A corrupt record must not brick capture: start clean, keep capturing.
		return emptyState();
	}
}

async function readState(): Promise<OutboxState> {
	return parseState(await getStorage().get(OUTBOX_STORAGE_KEY));
}

async function writeState(state: OutboxState): Promise<void> {
	await getStorage().set(OUTBOX_STORAGE_KEY, JSON.stringify(state));
}

let chain: Promise<unknown> = Promise.resolve();

/** Run one storage critical section at a time, in call order. */
function locked<T>(body: () => Promise<T>): Promise<T> {
	const run = chain.then(body, body);
	chain = run.then(
		() => undefined,
		() => undefined,
	);
	return run;
}

/** Tell the window that the queue depth moved (SSR-safe no-op). */
export function notifyOutboxChanged(): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(OUTBOX_CHANGED_EVENT));
}

// ---------------------------------------------------------------------------
// The public queue API
// ---------------------------------------------------------------------------

/** Append one op. The key is minted here when the caller did not supply one
 *  (and is never regenerated later); re-enqueuing the same key is a no-op,
 *  so a reload replay cannot double-queue. */
export async function enqueue(op: OutboxInput): Promise<void> {
	await locked(async () => {
		const state = await readState();
		const key = op.idempotencyKey?.trim() || newOutboxKey();
		if (state.ops.some((queued) => queued.idempotencyKey === key)) return;
		state.ops.push({
			...op,
			idempotencyKey: key,
			queuedAt: op.queuedAt ?? new Date().toISOString(),
		});
		await writeState(state);
	});
	notifyOutboxChanged();
}

/** Remove one op by key (the undo of an unsent capture). Returns whether it
 *  was there. Parked ops are not in the queue and are not touched. */
export async function remove(idempotencyKey: string): Promise<boolean> {
	const removed = await locked(async () => {
		const state = await readState();
		const next = state.ops.filter((op) => op.idempotencyKey !== idempotencyKey);
		if (next.length === state.ops.length) return false;
		state.ops = next;
		await writeState(state);
		return true;
	});
	if (removed) notifyOutboxChanged();
	return removed;
}

/** How many writes are waiting for the host (the badge's number). */
export async function pendingCount(): Promise<number> {
	return locked(async () => (await readState()).ops.length);
}

/** How many writes were parked with a permanent error (informational). */
export async function parkedCount(): Promise<number> {
	return locked(async () => (await readState()).parked.length);
}

/** Read the parked messages — the future "couldn't save" surface. */
export async function parkedOps(): Promise<ParkedOutboxOp[]> {
	return locked(async () => (await readState()).parked);
}

let activeDrain: Promise<DrainResult> | null = null;

/** One drain pass, oldest first. See the header for the ordering/parking
 *  contract. Concurrent callers share the one in-flight pass (the mount
 *  drain and the interval must never send the same op twice). */
export function drain(send: OutboxSender): Promise<DrainResult> {
	if (activeDrain !== null) return activeDrain;
	const run = runDrain(send);
	activeDrain = run;
	const settle = () => {
		if (activeDrain === run) activeDrain = null;
	};
	run.then(settle, settle);
	return run;
}

async function runDrain(send: OutboxSender): Promise<DrainResult> {
	// Snapshot under the lock; transport calls happen outside it, so an
	// enqueue during a slow send lands in the queue for the next pass.
	const snapshot = await locked(readState);
	let sent = 0;
	let parked = 0;
	let retrying = false;
	let error: string | null = null;

	for (const op of snapshot.ops) {
		let result: OutboxSendResult;
		try {
			result = await send(op);
		} catch (err) {
			result = { ok: false, retry: true, message: err instanceof Error ? err.message : "send failed" };
		}
		if (result.ok) {
			await locked(async () => {
				const state = await readState();
				state.ops = state.ops.filter((queued) => queued.idempotencyKey !== op.idempotencyKey);
				await writeState(state);
			});
			sent += 1;
			continue;
		}
		error = result.message ?? "send failed";
		if (result.retry) {
			// Stop the pass: never let op N+1 overtake the failed op N.
			retrying = true;
			break;
		}
		// Permanent (4xx): park it with its message and keep draining the rest.
		await locked(async () => {
			const state = await readState();
			state.ops = state.ops.filter((queued) => queued.idempotencyKey !== op.idempotencyKey);
			state.parked.push({
				...op,
				parkedAt: new Date().toISOString(),
				message: result.message ?? "rejected",
			});
			await writeState(state);
		});
		parked += 1;
	}

	const remaining = await locked(async () => (await readState()).ops.length);
	if (sent > 0 || parked > 0 || retrying) notifyOutboxChanged();
	return { sent, remaining, parked, retrying, error };
}
