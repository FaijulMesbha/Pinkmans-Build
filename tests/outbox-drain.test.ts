/**
 * Segment 06 · task 06.4 — the drain loop's contract with the wire.
 *
 * `sendOutboxOp` is the capture route's one client transport, so these pins
 * stub `fetch` and read what the queue does around it: a 5xx/429/transport
 * failure keeps the op queued (and the retry reuses the same
 * Idempotency-Key), a 4xx parks it with the server's message and never
 * retries, order is preserved across a blocking failure, and a repeated key
 * is only ever sent once. `backoffDelayMs` and the badge render are pure.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { backoffDelayMs, OfflineBadge } from "../components/waffle/offline-badge.tsx";
import { sendOutboxOp, takeOutboxResult } from "../components/waffle/capture-dialog.tsx";
import {
	drain,
	enqueue,
	newOutboxKey,
	parkedCount,
	parkedOps,
	pendingCount,
	resetOutboxForTest,
	type OutboxInput,
} from "../lib/outbox.ts";

const capture = (text: string, idempotencyKey?: string): OutboxInput => ({
	kind: "capture",
	text,
	chip: null,
	...(idempotencyKey === undefined ? {} : { idempotencyKey }),
});

// ── The acceptance test's real host: segment 05's route handlers, on a temp
// data dir. LH_DATA_DIR must be set before config.ts is first imported, which
// is why these imports are dynamic (the component imports above never touch
// the server layer).
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-outbox-drain-test-"));
process.env.LH_DATA_DIR = DATA_DIR;
const entriesRoute = await import("../app/api/waffle/entries/route.ts");
const { resetWaffleDbForTest } = await import("../src/server/waffle/db.ts");

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const originalFetch = globalThis.fetch;
let calls: { url: string; init?: RequestInit }[] = [];

/** Answer the next fetches from the handler list (the last one repeats). */
function stubFetch(handlers: (() => Response | Promise<Response>)[]): void {
	calls = [];
	let index = 0;
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		calls.push({ url: String(input), init });
		const handler = handlers[Math.min(index, handlers.length - 1)];
		index += 1;
		if (handler === undefined) throw new Error("stubFetch: no handler");
		return handler();
	}) as typeof fetch;
}

function headerOf(call: { init?: RequestInit }, name: string): string {
	const headers = call.init?.headers as Record<string, string> | undefined;
	return headers?.[name] ?? "";
}

function bodyOf(call: { init?: RequestInit }): { text?: string; chip?: string } {
	return JSON.parse(String(call.init?.body ?? "{}")) as { text?: string; chip?: string };
}

const okEntry = (id: string) =>
	Response.json({ entry: { id }, task: null, parsed: {} });

beforeEach(() => {
	resetOutboxForTest();
});

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("backoffDelayMs — 1s, 2s, 4s, … capped at 30s", () => {
	it("ladders exponentially and holds the cap", () => {
		assert.deepEqual(
			[1, 2, 3, 4, 5, 6, 7, 20].map(backoffDelayMs),
			[1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000],
		);
	});
});

describe("OfflineBadge — n queued in gold, hidden at zero", () => {
	it("renders the count", () => {
		const html = renderToStaticMarkup(React.createElement(OfflineBadge, { count: 2 }));
		assert.ok(html.includes("2 queued"), html);
		assert.ok(html.includes('data-testid="waffle-offline-badge"'));
		assert.ok(html.includes("text-lh-gold"));
		assert.ok(html.includes('data-count="2"'));
	});
	it("disappears at zero", () => {
		assert.equal(renderToStaticMarkup(React.createElement(OfflineBadge, { count: 0 })), "");
		assert.equal(renderToStaticMarkup(React.createElement(OfflineBadge, { count: -1 })), "");
	});
});

describe("sendOutboxOp — the wire contract", () => {
	it("posts text + chip + Idempotency-Key and remembers the result for Undo", async () => {
		stubFetch([() => okEntry("entry-1")]);
		const key = newOutboxKey();
		const result = await sendOutboxOp({ kind: "capture", idempotencyKey: key, text: "buy milk", chip: "note", queuedAt: new Date().toISOString() });
		assert.equal(result.ok, true);
		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.url, "/api/waffle/entries");
		assert.equal(headerOf(calls[0]!, "Idempotency-Key"), key);
		assert.equal(bodyOf(calls[0]!).text, "buy milk");
		assert.equal(bodyOf(calls[0]!).chip, "note");
		assert.equal(takeOutboxResult(key)?.entry.id, "entry-1");
		assert.equal(takeOutboxResult(key), undefined, "the record is taken once");
	});

	it("5xx, 429 and a thrown transport are transient", async () => {
		stubFetch([() => new Response("boom", { status: 500 })]);
		const op = { kind: "capture" as const, idempotencyKey: "k1", text: "x", chip: null, queuedAt: "" };
		assert.equal((await sendOutboxOp(op)).retry, true);
		stubFetch([() => new Response("slow down", { status: 429 })]);
		assert.equal((await sendOutboxOp(op)).retry, true);
		stubFetch([() => Promise.reject(new TypeError("fetch failed"))]);
		const thrown = await sendOutboxOp(op);
		assert.equal(thrown.retry, true);
		assert.equal(thrown.message, "offline");
	});

	it("a 4xx is permanent and carries the server's readable message", async () => {
		stubFetch([() => Response.json({ error: "text must be a non-empty string" }, { status: 400 })]);
		const result = await sendOutboxOp({ kind: "capture", idempotencyKey: "k2", text: "x", chip: null, queuedAt: "" });
		assert.equal(result.ok, false);
		assert.equal(result.retry, false);
		assert.equal(result.message, "text must be a non-empty string");
	});
});

describe("the drain loop against a flaky host", () => {
	it("a failed POST keeps the capture and retries with the same key exactly once", async () => {
		await enqueue(capture("the thought must survive"));
		stubFetch([
			() => new Response("boom", { status: 500 }),
			() => okEntry("entry-9"),
		]);

		const failed = await drain(sendOutboxOp);
		assert.equal(failed.sent, 0);
		assert.equal(failed.remaining, 1);
		assert.equal(failed.retrying, true);
		assert.equal(await pendingCount(), 1);

		const sent = await drain(sendOutboxOp);
		assert.equal(sent.sent, 1);
		assert.equal(sent.remaining, 0);
		assert.equal(await pendingCount(), 0);

		assert.equal(calls.length, 2);
		assert.equal(headerOf(calls[0]!, "Idempotency-Key"), headerOf(calls[1]!, "Idempotency-Key"));
		assert.equal(bodyOf(calls[0]!).text, bodyOf(calls[1]!).text);

		// One entry: the queue is empty, so a third pass sends nothing.
		const third = await drain(sendOutboxOp);
		assert.equal(third.sent, 0);
		assert.equal(calls.length, 2);
	});

	it("order is preserved across a blocking failure (no overtaking)", async () => {
		await enqueue(capture("first"));
		await enqueue(capture("second"));
		stubFetch([
			() => new Response("boom", { status: 503 }),
			() => okEntry("entry-a"),
		]);
		const blocked = await drain(sendOutboxOp);
		assert.equal(blocked.remaining, 2);
		assert.equal(calls.length, 1, "the second op must not be attempted");
		assert.equal(bodyOf(calls[0]!).text, "first");

		await drain(sendOutboxOp);
		assert.equal(calls.length, 3, "one retry of first, then second");
		assert.equal(bodyOf(calls[1]!).text, "first");
		assert.equal(bodyOf(calls[2]!).text, "second");
		assert.equal(await pendingCount(), 0);
	});

	it("a 4xx parks the op with its message instead of retrying forever", async () => {
		await enqueue(capture("bad"));
		stubFetch([() => Response.json({ error: "text must be a non-empty string" }, { status: 400 })]);
		const result = await drain(sendOutboxOp);
		assert.equal(result.parked, 1);
		assert.equal(result.remaining, 0);
		assert.equal(result.retrying, false);
		assert.equal(result.error, "text must be a non-empty string");
		// The badge disappears (nothing pending), the op is kept with its message.
		assert.equal(await pendingCount(), 0);
		assert.equal(await parkedCount(), 1);
		assert.equal((await parkedOps())[0]?.message, "text must be a non-empty string");
		// It never goes back on the wire.
		await drain(sendOutboxOp);
		assert.equal(calls.length, 1);
	});

	it("the same key enqueued twice is sent once", async () => {
		const key = newOutboxKey();
		await enqueue(capture("one thought", key));
		await enqueue(capture("one thought", key));
		stubFetch([() => okEntry("entry-once")]);
		const result = await drain(sendOutboxOp);
		assert.equal(result.sent, 1);
		assert.equal(calls.length, 1);
		assert.equal(headerOf(calls[0]!, "Idempotency-Key"), key);
	});
});

describe("acceptance — host away, then back (real route, temp DB)", () => {
	/** The real POST/GET handlers as the transport: one request in, one
	 *  Response out, exactly what the browser would exercise. */
	function routeFetch(): void {
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
			const request = new Request(`http://waffle.local${String(input)}`, {
				method: init?.method ?? "GET",
				headers: init?.headers as HeadersInit | undefined,
				body: init?.body as BodyInit | undefined,
			});
			return entriesRoute.POST(request);
		}) as typeof fetch;
	}

	it("the capture stays queued while the host is down and lands in the log EXACTLY once when it returns", async () => {
		const key = newOutboxKey();
		await enqueue(capture("call dentist tomorrow 5pm", key));

		// Host down: the real transport cannot reach it.
		stubFetch([() => Promise.reject(new TypeError("fetch failed"))]);
		const down = await drain(sendOutboxOp);
		assert.equal(down.remaining, 1);
		assert.equal(down.sent, 0);
		assert.equal(await pendingCount(), 1, "the badge's number while the host is away");

		// Host back: the same queued op, same key, through the real route.
		routeFetch();
		const up = await drain(sendOutboxOp);
		assert.equal(up.sent, 1);
		assert.equal(await pendingCount(), 0, "the badge disappears");

		// The Inbox's own read (the surface's query) sees it exactly once.
		const listed = (await (
			await entriesRoute.GET(
				new Request("http://waffle.local/api/waffle/entries?limit=10&includeArchived=0"),
			)
		).json()) as { entries: { title: string; kind: string }[] };
		assert.equal(listed.entries.length, 1);
		assert.equal(listed.entries[0]?.title, "call dentist");

		// And the key really is the protection: a replay writes nothing.
		const replay = await entriesRoute.POST(
			new Request("http://waffle.local/api/waffle/entries", {
				method: "POST",
				headers: { "content-type": "application/json", "Idempotency-Key": key },
				body: JSON.stringify({ text: "call dentist tomorrow 5pm" }),
			}),
		);
		assert.equal(replay.status, 200);
		const afterReplay = (await (
			await entriesRoute.GET(
				new Request("http://waffle.local/api/waffle/entries?limit=10&includeArchived=0"),
			)
		).json()) as { entries: unknown[] };
		assert.equal(afterReplay.entries.length, 1, "a retry must never duplicate the capture");
	});
});
