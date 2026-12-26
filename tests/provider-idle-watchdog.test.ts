/**
 * THE THINKING HANG (owner report): a DeepSeek turn sat on THINKING…
 * forever — no provider deadline, no heartbeat, nothing that ever settled
 * the turn. The fix is an INACTIVITY watchdog in models.ts around every
 * engine streamFn: silence (not total time) is fatal, so long reasoning
 * that keeps emitting thinking tokens is never killed.
 *
 * Fakes only, no network: a streamFn that never emits, one that stalls
 * mid-stream, one that goes silent after a delta, and a healthy one.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { Agent } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxProvider, type Model } from "@earendil-works/pi-ai";
import { APP_IDENTITY, piEngineForSpec, piModels, providerIdleTimeoutMs, withIdleWatchdog } from "../src/agent/models.ts";
import { runPiTurn } from "../src/server/pi/ui-stream.ts";

const original = process.env.LH_PROVIDER_IDLE_TIMEOUT_MS;
afterEach(() => {
	if (original === undefined) delete process.env.LH_PROVIDER_IDLE_TIMEOUT_MS;
	else process.env.LH_PROVIDER_IDLE_TIMEOUT_MS = original;
});

// A real catalog model (piEngineForSpec resolves by id); its provider is
// registered once in the process-wide collection, like production.
const faux = fauxProvider();
piModels().setProvider(faux.provider);
const model = faux.getModel() as Model<never>;

/** A stream function that pushes the scripted events, then goes SILENT
 *  (never ends) — exactly what a hung provider socket looks like. */
function silentAfter(events: unknown[]) {
	let signalSeen: AbortSignal | undefined;
	const streamFn = ((_model: unknown, _context: unknown, options?: { signal?: AbortSignal }) => {
		signalSeen = options?.signal;
		return {
			async *[Symbol.asyncIterator]() {
				for (const event of events) yield event;
				await new Promise(() => {}); // never resolves, never ends
			},
		};
	}) as never;
	return { streamFn, aborted: () => signalSeen?.aborted === true };
}

describe("provider idle watchdog", () => {
	it("defaults to 120 s and honors LH_PROVIDER_IDLE_TIMEOUT_MS", () => {
		delete process.env.LH_PROVIDER_IDLE_TIMEOUT_MS;
		assert.equal(providerIdleTimeoutMs(), 120_000);
		process.env.LH_PROVIDER_IDLE_TIMEOUT_MS = "250";
		assert.equal(providerIdleTimeoutMs(), 250);
	});

	it("settles a silent stream as stopReason error within the window", async () => {
		const { streamFn, aborted } = silentAfter([]);
		const watched = withIdleWatchdog(streamFn, () => 60);
		const started = performance.now();
		const outcome = (await watched(model, {} as never)) as unknown as AsyncIterable<{ type: string; error?: { stopReason: string; errorMessage?: string } }>;
		const types: string[] = [];
		let errorMessage = "";
		for await (const event of outcome) {
			types.push(event.type);
			if (event.type === "error") errorMessage = event.error?.errorMessage ?? "";
		}
		const elapsed = performance.now() - started;
		assert.deepEqual(types, ["error"], "nothing streamed, one error event");
		assert.match(errorMessage, /sent nothing for 60 ms/);
		assert.ok(elapsed < 1_000, `settled in ${Math.round(elapsed)} ms`);
		assert.ok(aborted(), "the provider request was aborted");
	});

	it("resets on every event — a stream that keeps talking never trips", async () => {
		const message = fauxAssistantMessage("hi");
		const streamFn = ((_m: unknown, _c: unknown, options?: { signal?: AbortSignal }) => ({
			async *[Symbol.asyncIterator]() {
				for (let i = 0; i < 8; i++) {
					await new Promise((r) => setTimeout(r, 25)); // 8 × 25 ms > the 80 ms cap
					yield { type: "text_delta", delta: "x", partial: message };
				}
				yield { type: "done", reason: "stop", message };
			},
		})) as never;
		const types: string[] = [];
		for await (const event of withIdleWatchdog(streamFn, () => 80)(model, {} as never) as unknown as AsyncIterable<{ type: string }>) types.push(event.type);
		assert.equal(types.at(-1), "done");
		assert.equal(types.filter((t) => t === "error").length, 0);
	});

	it("a real Agent turn settles: an error message_end + agent_end inside the watchdog window", async () => {
		process.env.LH_PROVIDER_IDLE_TIMEOUT_MS = "80";
		const silent = silentAfter([]);
		const engine = piEngineForSpec({ provider: faux.provider.id, id: model.id, thinkingLevel: "off" });
		const agent = new Agent({
			identity: APP_IDENTITY,
			initialState: {
				systemPrompt: "test",
				model: engine.model,
				thinkingLevel: "off",
				messages: [{ role: "user", content: "hello", timestamp: Date.now() } as never],
			},
			streamFn: withIdleWatchdog(silent.streamFn),
		});
		const types: string[] = [];
		agent.subscribe((event) => { types.push(event.type); });
		const handle = runPiTurn({ agent, onFinish() {} });
		const wire = await new Response(handle.subscribe()).text();
		assert.match(wire, /"stopReason":"error"/);
		assert.match(wire, /sent nothing for 80 ms/);
		assert.equal(wire.trimEnd().endsWith("data: [DONE]"), true);
		assert.ok(types.includes("agent_end"));
	});

	it("relays an outer abort as an error settle instead of hanging", async () => {
		const { streamFn } = silentAfter([]);
		const outer = new AbortController();
		const iterator = withIdleWatchdog(streamFn, () => 10_000)(model, {} as never, { signal: outer.signal } as never) as unknown as AsyncIterable<{ type: string; error?: { errorMessage?: string; stopReason?: string } }>;
		setTimeout(() => outer.abort(), 20);
		const types: string[] = [];
		let text = "";
		for await (const event of iterator) { types.push(event.type); text = event.error?.errorMessage ?? ""; }
		assert.deepEqual(types, ["error"]);
		assert.equal(text, "Request was aborted");
	});
});
