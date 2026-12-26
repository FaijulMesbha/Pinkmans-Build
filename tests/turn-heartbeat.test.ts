/**
 * The turn stream now sends an SSE comment heartbeat (`: ping`) while a
 * view is open — the THINKING… hang showed a silent provider leaves an
 * SSE connection with no bytes for minutes, and intermediaries (or the
 * client's own liveness checks) idle such a socket out. Fakes only.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Agent } from "@earendil-works/pi-agent-core";
import { runPiTurn } from "../src/server/pi/ui-stream.ts";

/** An agent whose turn stays open until release() is called. */
function hangingAgent(): { agent: Agent; release: () => void } {
	const listeners: Array<(event: never) => unknown> = [];
	let release!: () => void;
	const closed = new Promise<void>((resolve) => (release = resolve));
	return {
		agent: {
			state: { messages: [] },
			subscribe(listener: (event: never) => unknown) {
				listeners.push(listener);
				return () => {};
			},
			async continue() {
				await closed;
				for (const listener of listeners) await listener({ type: "agent_end", messages: [] } as never);
			},
			abort() {},
		} as unknown as Agent,
		release,
	};
}

/** Read SSE chunks until predicate is satisfied or the deadline passes. */
async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, predicate: (all: string) => boolean, budgetMs: number): Promise<string> {
	const decoder = new TextDecoder();
	let all = "";
	const deadline = Date.now() + budgetMs;
	while (Date.now() < deadline) {
		const { value, done } = await Promise.race([
			reader.read(),
			new Promise<{ value?: Uint8Array; done?: boolean }>((resolve) => setTimeout(() => resolve({ value: undefined, done: false }), 50)),
		]);
		if (done) break;
		if (value) all += decoder.decode(value, { stream: true });
		if (predicate(all)) break;
	}
	return all;
}

describe("turn stream heartbeat", () => {
	it("emits a `: ping` frame while the turn is idle, and stops at settle", async () => {
		const { agent, release } = hangingAgent();
		const handle = runPiTurn({ agent, onFinish() {}, heartbeatMs: 20 });
		const reader = handle.subscribe().getReader();
		const idle = await readUntil(reader, (all) => (all.match(/: ping\n\n/g) ?? []).length >= 2, 2_000);
		assert.ok((idle.match(/: ping\n\n/g) ?? []).length >= 2, `expected heartbeats, got ${JSON.stringify(idle.slice(0, 200))}`);
		release();
		const rest = await readUntil(reader, (all) => all.includes("[DONE]"), 2_000);
		const after = await readUntil(reader, () => false, 100);
		assert.ok(rest.includes("data: [DONE]"), "the turn still ends with [DONE]");
		assert.equal(after, "", "no frame after [DONE]");
	});

	it("a detached view stops its heartbeat", async () => {
		const { agent, release } = hangingAgent();
		const handle = runPiTurn({ agent, onFinish() {}, heartbeatMs: 10 });
		const reader = handle.subscribe().getReader();
		await readUntil(reader, (all) => all.includes(": ping"), 1_000);
		await reader.cancel();
		// Nothing throws after cancel, and the turn still settles on release.
		release();
	});
});
