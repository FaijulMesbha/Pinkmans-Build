/**
 * Segment 06 · task 06.2 — the client outbox's queue mechanics.
 *
 * The outbox is a pure, injectable queue: storage is a Map here, the
 * transport is a fake `send`. These pins cover the promises design §8.1
 * makes: the key is minted once at enqueue, FIFO order survives a transient
 * failure (no overtaking, no dropping), a permanent 4xx parks with its
 * message, and the queue survives a reload because it is serialized through
 * the storage port.
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
	createMemoryOutboxStorage,
	drain,
	enqueue,
	newOutboxKey,
	OUTBOX_STORAGE_KEY,
	pendingCount,
	readOutboxRawForTest,
	remove,
	resetOutboxForTest,
	setOutboxStorage,
	type OutboxInput,
	type OutboxSendResult,
} from "../lib/outbox.ts";

function capture(text: string, idempotencyKey?: string): OutboxInput {
	return {
		kind: "capture",
		text,
		chip: null,
		...(idempotencyKey === undefined ? {} : { idempotencyKey }),
	};
}

const OK: OutboxSendResult = { ok: true, retry: false };

beforeEach(() => {
	resetOutboxForTest();
});

describe("enqueue", () => {
	it("mints the idempotency key once and keeps the op pending", async () => {
		await enqueue(capture("buy milk"));
		assert.equal(await pendingCount(), 1);
		const seen: string[] = [];
		await drain(async (op) => {
			seen.push(op.idempotencyKey);
			return OK;
		});
		assert.equal(seen.length, 1);
		assert.ok(seen[0]!.length > 0, "the key must be a non-empty string");
		assert.equal(await pendingCount(), 0);
	});

	it("re-enqueuing the same key is a no-op (a reload replay cannot double-queue)", async () => {
		const key = newOutboxKey();
		await enqueue(capture("first", key));
		await enqueue(capture("first", key));
		assert.equal(await pendingCount(), 1);
	});

	it("remove() pops an unsent op and reports whether it was there", async () => {
		const key = newOutboxKey();
		await enqueue(capture("undo me", key));
		assert.equal(await remove(key), true);
		assert.equal(await pendingCount(), 0);
		assert.equal(await remove(key), false);
	});
});

describe("drain — order and failure contract", () => {
	it("sends in FIFO order and empties the queue", async () => {
		await enqueue(capture("a"));
		await enqueue(capture("b"));
		await enqueue(capture("c"));
		const order: string[] = [];
		const result = await drain(async (op) => {
			order.push(op.text);
			return OK;
		});
		assert.deepEqual(order, ["a", "b", "c"]);
		assert.deepEqual(
			{ sent: result.sent, remaining: result.remaining, retrying: result.retrying },
			{ sent: 3, remaining: 0, retrying: false },
		);
	});

	it("a transient failure stops the pass, keeps everything, and reuses the same key", async () => {
		await enqueue(capture("a"));
		await enqueue(capture("b"));
		const firstPass: string[] = [];
		const failed = await drain(async (op) => {
			firstPass.push(op.idempotencyKey);
			return { ok: false, retry: true, message: "offline" };
		});
		assert.equal(failed.sent, 0);
		assert.equal(failed.parked, 0);
		assert.equal(failed.remaining, 2);
		assert.equal(failed.retrying, true);
		assert.equal(failed.error, "offline");
		// Stopped at the FIRST op — "b" must never overtake "a".
		assert.equal(firstPass.length, 1);

		const secondPass: { key: string; text: string }[] = [];
		const ok = await drain(async (op) => {
			secondPass.push({ key: op.idempotencyKey, text: op.text });
			return OK;
		});
		assert.equal(ok.sent, 2);
		assert.equal(await pendingCount(), 0);
		assert.deepEqual(
			secondPass.map((entry) => entry.text),
			["a", "b"],
		);
		assert.equal(secondPass[0]!.key, firstPass[0], "the retry must reuse the enqueue-time key");
	});

	it("a permanent 4xx parks the op with its message and the queue keeps moving", async () => {
		await enqueue(capture("bad"));
		await enqueue(capture("good"));
		const result = await drain(async (op) =>
			op.text === "bad"
				? { ok: false, retry: false, message: "text must be a non-empty string" }
				: OK,
		);
		assert.equal(result.parked, 1);
		assert.equal(result.sent, 1);
		assert.equal(result.remaining, 0);
		assert.equal(result.retrying, false);
		assert.equal(result.error, "text must be a non-empty string");
		// Parked ops do not come back on the next pass.
		const again = await drain(async () => OK);
		assert.equal(again.sent, 0);
		assert.equal(again.parked, 0);
	});

	it("concurrent drains share one in-flight pass (no double send)", async () => {
		await enqueue(capture("once"));
		let calls = 0;
		const send = async (): Promise<OutboxSendResult> => {
			calls += 1;
			await Promise.resolve();
			return OK;
		};
		const [a, b] = await Promise.all([drain(send), drain(send)]);
		assert.equal(calls, 1);
		assert.deepEqual(a, b);
	});
});

describe("reload survival", () => {
	it("rehydrates the same queue (and the same keys) in a fresh process-shaped store", async () => {
		const store = createMemoryOutboxStorage();
		setOutboxStorage(store);
		await enqueue(capture("alpha"));
		await enqueue(capture("beta"));
		const serialized = await readOutboxRawForTest();
		assert.ok(serialized !== null && serialized !== "");
		assert.ok(serialized.includes("alpha"));

		// A fresh module-level storage is exactly what a page reload leaves:
		// the same bytes under OUTBOX_STORAGE_KEY, a new in-memory instance.
		setOutboxStorage(createMemoryOutboxStorage(serialized));
		assert.equal(await pendingCount(), 2);
		const order: string[] = [];
		const keys = new Set<string>();
		await drain(async (op) => {
			order.push(op.text);
			keys.add(op.idempotencyKey);
			return OK;
		});
		assert.deepEqual(order, ["alpha", "beta"]);
		assert.equal(keys.size, 2);
	});

	it("a corrupt record starts clean instead of bricking capture", async () => {
		const store = createMemoryOutboxStorage();
		setOutboxStorage(store);
		await store.set(OUTBOX_STORAGE_KEY, "{not json");
		assert.equal(await pendingCount(), 0);
		await enqueue(capture("still works"));
		assert.equal(await pendingCount(), 1);
	});
});
