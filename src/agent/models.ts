import {
	clampThinkingLevel,
	createModels,
	getSupportedThinkingLevels,
	type Api,
	type AssistantMessage,
	type AssistantMessageEvent,
	type AssistantMessageEventStream,
	type Model,
	type Models,
	type StreamFunction,
} from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { type ModelRole } from "../../config.ts";
import { DEFAULT_THINKING_ORDER } from "../core/settings.ts";
import packageMetadata from "../../package.json" with { type: "json" };
import { chatGPTModel } from "./chatgpt-bridge.ts";
import { chatGPTStream } from "./chatgpt-stream.ts";
import type { ChatGPTDispatchLifecycle } from "./chatgpt-request-cycle.ts";
import { nativeSubscriptionId, nativeSubscriptionModel } from "./subscription-bridge.ts";
import { nativeSubscriptionStream } from "./subscription-stream.ts";

/** App identity is immutable and shared by Models and every native Agent.
 * Agent's default Pi attribution otherwise overrides the Models identity. */
export const APP_IDENTITY = Object.freeze({
	userAgent: Object.freeze({ custom: `learnharness/${packageMetadata.version}` }),
	attribution: Object.freeze({ name: packageMetadata.name, url: packageMetadata.homepage }),
});

/**
 * The one engine factory every agent's model comes from (the pi-ai swap,
 * docs/pi-engine-swap.md). BYOK ALL THE WAY DOWN (owner, 2026-09-22):
 * there are no factory pins — every engine resolves from a RESOLVED SPEC
 * (the settings chain's output) and the one builder here wires it to
 * pi-ai's federated catalogs.
 *
 * An "engine" is the model + the stream function the agent loop runs on —
 * the two things a test fake replaces. Production engines resolve the model
 * from pi-ai's static catalogs and stream through the same Models
 * collection.
 */

export interface PiEngine {
	model: Model<Api>;
	streamFn: StreamFunction;
	/** The resolved (config-or-settings, CLAMPED) thinking level —
	 *  observability + tests; the streamFn pins it anyway. */
	level?: ThinkingLevel;
}

export type { ThinkingLevel };

let collection: ReturnType<typeof createModels> | undefined;

/** The process-wide pi-ai Models collection — EVERY builtin provider's
 *  catalog (model slots wave, 2026-09-20): engines and the picker resolve
 *  against all of pi-ai's per-provider catalogs, so a settings slot can pin
 *  any native model id. Auth is resolved per request by pi-ai itself from
 *  the environment (the keys seam reflects file-saved keys into env), and
 *  a provider with no key simply fails its stream with "not configured" —
 *  honest, late, and unreachable through the picker, which gates on
 *  keyPresent. */
export function piModels() {
	if (!collection) {
		collection = createModels({ identity: APP_IDENTITY });
		for (const provider of builtinProviders()) collection.setProvider(provider);
	}
	return collection;
}

/** OpenRouter API key (BYOK); tests never read this — they inject engines. */
export function openRouterApiKey(): string | undefined {
	return process.env.OPENROUTER_API_KEY || undefined;
}

/** A fully-resolved model pin — the shape every engine now comes from:
 *  the settings-resolution chain's output (role override → slot, or the
 *  chat's conversation chain). thinkingLevel is OPTIONAL: unset means
 *  the baked default resolves here (owner 2026-09-22) — the first entry
 *  of DEFAULT_THINKING_ORDER the model supports. */
export interface ResolvedModelSpec {
	provider: string;
	id: string;
	thinkingLevel?: ThinkingLevel;
}

/** The first entry of the baked default order the model supports (owner,
 *  2026-09-22). A non-reasoning model reports exactly ["off"], so the
 *  order walk lands there naturally. */
function defaultThinkingLevel(model: Model<Api>): ThinkingLevel {
	const supported = getSupportedThinkingLevels(model);
	for (const level of DEFAULT_THINKING_ORDER) {
		if (supported.includes(level)) return level;
	}
	return supported[0] ?? "off";
}

/** Inactivity watchdog: a provider call that streams NOTHING for this long
 *  is cut and settles as stopReason "error". Inactivity, not total time —
 *  long high-effort reasoning that keeps emitting thinking tokens is never
 *  killed (120 s default; LH_PROVIDER_IDLE_TIMEOUT_MS overrides). */
const DEFAULT_IDLE_TIMEOUT_MS = 120_000;

export function providerIdleTimeoutMs(): number {
	const raw = Number(process.env.LH_PROVIDER_IDLE_TIMEOUT_MS);
	return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_IDLE_TIMEOUT_MS;
}

/** Wrap a stream function so silence aborts it. pi-ai accepts `signal`
 *  (openai-completions forwards it to the SDK and reports an abort as a
 *  stopReason "error" message — this wrapper's own error event on a stalled
 *  stream does the same), so the watchdog aborts a private controller
 *  chained to the caller's signal. Exported for tests. */
export function withIdleWatchdog(streamFn: StreamFunction, idleMs: () => number = providerIdleTimeoutMs): StreamFunction {
	return (model, context, options) => {
		const outer = options?.signal;
		const controller = new AbortController();
		const relay = () => controller.abort(outer?.reason);
		if (outer?.aborted) relay();
		else outer?.addEventListener("abort", relay, { once: true });

		// Plain queue + finish(): a failure can fire from the timer OR the
		// reader, and a decided stream ignores later pushes. The iterator's
		// return() (an early break) fires only after the producer settled,
		// so a finished stream ends cleanly instead of throwing.
		const queue: AssistantMessageEvent[] = [];
		const waiters: Array<() => void> = [];
		let finished = false;
		let failed: string | undefined;
		let finalMessage: AssistantMessage | undefined;
		const wake = () => waiters.splice(0).forEach((w) => w());
		const end = () => { finished = true; queue.length = 0; wake(); };
		const push = (event: AssistantMessageEvent) => {
			if (finished) return;
			finished = event.type === "done" || event.type === "error";
			if (event.type === "done") finalMessage = event.message;
			else if (event.type === "error") finalMessage = event.error;
			else if ("partial" in event) finalMessage = event.partial;
			queue.push(event);
			wake();
		};
		// result() never waits for the consumer: it answers from the last
		// message pushed (pi answers result() only at a done/error event).
		const result = async () => {
			for (;;) {
				if (finalMessage) return finalMessage;
				if (finished && failed) throw new Error(failed);
				await new Promise<void>((resolve) => waiters.push(resolve));
			}
		};
		const out: AssistantMessageEventStream = {
			push,
			end,
			result,
			[Symbol.asyncIterator]: () => ({
				async next() {
					while (queue.length === 0) {
						if (finished) return { done: true, value: undefined };
						await new Promise<void>((resolve) => waiters.push(resolve));
					}
					return { done: false, value: queue.shift()! };
				},
			}),
		} as unknown as AssistantMessageEventStream;
		// The last partial seen (or a fresh shell when nothing streamed) —
		// the final message the agent loop persists as the failed turn.
		let lastPartial: AssistantMessage = {
			role: "assistant",
			content: [],
			stopReason: "error",
			timestamp: Date.now(),
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		};
		const fail = (errorMessage: string) => {
			lastPartial = { ...lastPartial, stopReason: "error", errorMessage };
			push({ type: "error", reason: "error", error: lastPartial });
		};
		void (async () => {
			let cause: "idle" | "aborted" | undefined;
			let lastAt = performance.now();
			const timer = setInterval(() => {
				if (cause) return;
				if (outer?.aborted) {
					cause = "aborted";
					controller.abort(outer.reason);
					fail("Request was aborted");
				} else if (performance.now() - lastAt >= idleMs()) {
					cause = "idle";
					controller.abort(new Error("idle timeout"));
					fail(`The model sent nothing for ${idleMs()} ms and the request was cancelled.`);
				}
			}, Math.max(10, Math.min(idleMs() / 4, 1_000)));
			timer.unref?.();
			let inner: ReturnType<StreamFunction>;
			const innerResult = () => (inner as unknown as { result?: () => Promise<AssistantMessage> }).result?.().catch(() => lastPartial) ?? Promise.resolve(lastPartial);
			try {
				inner = streamFn(model, context, { ...options, signal: controller.signal });
				const innerIter = inner[Symbol.asyncIterator]();
				for (;;) {
					const { value: event, done } = await innerIter.next();
					if (done) break;
					if (cause) break;
					lastAt = performance.now();
					if ("partial" in event) lastPartial = event.partial;
					push(event);
					if (finished) { await innerIter.return?.().catch(() => {}); return; }
				}
				// An early stop never counts as success: wait for the stream's
				// own final result (providers settle their terminal event a
				// tick after the last yielded one).
				if (!cause) fail((await innerResult()).stopReason === "aborted" ? "Request was aborted" : "The provider stream ended without a result.");
			} catch (err) {
				if (!cause) fail(String((err as Error)?.message ?? err));
			} finally {
				clearInterval(timer);
				outer?.removeEventListener("abort", relay);
				failed = "assistant stream ended without a result";
				finished = true;
				wake();
			}
		})();
		return out;
	};
}

/** The catalog model a spec names, or undefined when the catalog has none
 *  (the cloud OCR path asks its `input` modalities BEFORE building an
 *  engine — piEngineForSpec throws where this returns undefined). */
export function piModelForSpec(spec: ResolvedModelSpec): Model<Api> | undefined {
	const nativeId = nativeSubscriptionId(spec.provider);
	return spec.provider === "chatgpt" ? chatGPTModel(spec.id) : nativeId ? nativeSubscriptionModel(spec.provider, spec.id) : piModels().getModel(spec.provider, spec.id);
}

/** The production engine for a RESOLVED spec (model slots wave,
 *  2026-09-20): provider-aware catalog lookup + thinking clamp. The API
 *  key is resolved by pi-ai itself from the environment per request (the
 *  keys seam reflects file-saved keys into env), so the engine never
 *  hardcodes OpenRouter's. */
export function piEngineForSpec(spec: ResolvedModelSpec, background: boolean | (() => boolean) = true, lifecycle?: ChatGPTDispatchLifecycle): PiEngine {
	const models: Models = piModels();
	const nativeId = nativeSubscriptionId(spec.provider);
	const model = spec.provider === "chatgpt" ? chatGPTModel(spec.id) : nativeId ? nativeSubscriptionModel(spec.provider, spec.id) : models.getModel(spec.provider, spec.id);
	if (!model) {
		throw new Error(`${spec.provider} catalog has no model ${spec.id}`);
	}
	// UNSET level → the baked default order (first entry the model
	// supports); SET level → pi's native nearest-clamp (model swaps keep
	// the user's intent and adapt honestly).
	const level = spec.thinkingLevel
		? clampThinkingLevel(model, spec.thinkingLevel)
		: defaultThinkingLevel(model);
	return {
		model,
		level,
		// bound streamSimple: the agent loop forwards state.thinkingLevel as
		// `reasoning` (undefined = off on pi-ai's scale); the clamp above keeps
		// the pin honest even when config or settings drift off the map.
		streamFn: (requestModel, context, options) => {
			const purpose = typeof background === "function" ? background : () => background;
			const stream = spec.provider === "chatgpt" ? chatGPTStream(purpose, lifecycle) : nativeId ? nativeSubscriptionStream(models.getProvider(nativeId)!, purpose, lifecycle) : models.streamSimple.bind(models);
			// The watchdog guards every provider call: a stream that goes
			// silent settles as an error instead of hanging the turn.
			const pinned = (m: typeof requestModel, c: typeof context, o: typeof options) => stream(m, c, { ...o, reasoning: level === "off" ? undefined : level });
			return withIdleWatchdog(pinned)(requestModel, context, options);
		},
	};
}

/** The LEGACY role entry point — BYOK made it an honest THROWER (owner,
 *  2026-09-22): no factory pins exist to fall back to, and this module
 *  cannot read settings (architecture law — the agent layer never
 *  imports the server layer). Production resolves the chain in
 *  chat-handler and ALWAYS injects engines; reaching this means a
 *  wiring bug, so it fails loudly instead of guessing a model. */
export function piEngineFor(role: ModelRole): PiEngine {
	throw new Error(
		`no configured model for role "${role}" — set your model slots (settings → models)`,
	);
}
