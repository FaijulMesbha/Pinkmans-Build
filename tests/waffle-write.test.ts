/**
 * The write path (owner report, 2026-11-06): on a device that loads the host
 * over plain `http://<tailnet-ip>:3081`, `crypto.randomUUID` does not exist
 * (secure-context only). Every surface that minted its key with it threw
 * BEFORE `fetch`, and the empty `catch` turned Save / Complete / Duplicate /
 * Add reminder into buttons that silently did nothing.
 *
 * These pins hold the two laws that prevent a repeat:
 *  1. the key is minted without `randomUUID` (insecure context);
 *  2. an HTTP refusal is RETURNED with the route's own message, never
 *     swallowed.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { newOutboxKey, newWriteKey } from "../lib/outbox.ts";
import { sendWrite, UNREACHABLE_MESSAGE, type WriteResult } from "../components/waffle/write.ts";

const realCrypto = globalThis.crypto;
const realFetch = globalThis.fetch;

afterEach(() => {
	Object.defineProperty(globalThis, "crypto", { value: realCrypto, configurable: true, writable: true });
	globalThis.fetch = realFetch;
});

/** A browser crypto with no randomUUID, exactly what http:// gives you. */
function installInsecureCrypto({ getRandomValues = true } = {}): void {
	let calls = 0;
	const insecure = getRandomValues
		? {
				getRandomValues: (buffer: Uint8Array) => {
					calls += 1;
					for (let index = 0; index < buffer.length; index += 1) buffer[index] = (index + calls) & 0xff;
					return buffer;
				},
			}
		: {};
	Object.defineProperty(globalThis, "crypto", { value: insecure, configurable: true, writable: true });
}

describe("the write key survives an insecure context", () => {
	it("mints a key when randomUUID is missing (getRandomValues fallback)", () => {
		installInsecureCrypto();
		const key = newWriteKey();
		assert.equal(typeof key, "string");
		assert.ok(key.length >= 16, `key too short: ${key}`);
		assert.notEqual(key, newOutboxKey(), "two keys must not collide");
	});

	it("still mints a key when the platform has no WebCrypto at all", () => {
		installInsecureCrypto({ getRandomValues: false });
		const key = newWriteKey();
		assert.match(key, /^op_/);
		assert.ok(key.length > 8);
	});

	it("keeps the UUID shape when randomUUID is available", () => {
		const key = newWriteKey();
		assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
	});
});

describe("sendWrite reports instead of swallowing", () => {
	it("sends a POST with an Idempotency-Key even in an insecure context", async () => {
		installInsecureCrypto();
		const calls: { url: string; init: RequestInit }[] = [];
		globalThis.fetch = (async (url: string, init: RequestInit) => {
			calls.push({ url: String(url), init });
			return new Response(JSON.stringify({ id: "r_1" }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}) as typeof fetch;

		const result = await sendWrite("/api/waffle/reminders", {
			body: { taskId: "t_1", kind: "relative", offsetMin: 30 },
		});
		assert.equal(result.ok, true);
		assert.equal(calls.length, 1, "the request must actually be issued");
		const headers = new Headers(calls[0]!.init.headers);
		assert.ok((headers.get("idempotency-key") ?? "").length > 0);
		assert.equal(calls[0]!.init.method, "POST");
		assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), {
			taskId: "t_1",
			kind: "relative",
			offsetMin: 30,
		});
		assert.deepEqual((result as { body: unknown }).body, { id: "r_1" });
	});

	it("returns the route's own message on a refusal", async () => {
		globalThis.fetch = (async () =>
			new Response(JSON.stringify({ error: "reminder kind needs a due time" }), {
				status: 400,
				headers: { "content-type": "application/json" },
			})) as typeof fetch;

		const result: WriteResult = await sendWrite("/api/waffle/reminders", { body: {} });
		assert.equal(result.ok, false);
		if (result.ok) return;
		assert.equal(result.status, 400);
		assert.equal(result.message, "reminder kind needs a due time");
	});

	it("a network failure names the outcome honestly", async () => {
		globalThis.fetch = (async () => {
			throw new TypeError("Failed to fetch");
		}) as typeof fetch;

		const result = await sendWrite("/api/waffle/tasks", { body: { title: "x" } });
		assert.equal(result.ok, false);
		if (result.ok) return;
		assert.equal(result.message, UNREACHABLE_MESSAGE);
		assert.equal(result.status, null);
	});

	it("PATCH and DELETE carry no idempotency key (the route does not ask)", async () => {
		const seen: RequestInit[] = [];
		globalThis.fetch = (async (_url: string, init: RequestInit) => {
			seen.push(init);
			return new Response(null, { status: 204 });
		}) as typeof fetch;

		await sendWrite("/api/waffle/tasks/t_1", { method: "PATCH", body: { title: "x" } });
		await sendWrite("/api/waffle/tasks/t_1", { method: "DELETE" });
		assert.equal(new Headers(seen[0]!.headers).get("idempotency-key"), null);
		assert.equal(new Headers(seen[1]!.headers).get("idempotency-key"), null);
	});
});
