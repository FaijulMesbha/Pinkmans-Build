/**
 * CLOUD MEDIA JOBS (cloud wave, 2026-11) — OCR and speech without a local
 * worker. Both executors either RETURN a result, or return `unavailable`
 * (and the caller marks the media unavailable + completes the job): an
 * unconfigured model is never retried, only a real model failure throws
 * into the queue's retry/backoff.
 *
 * OCR — the resolved `vision` slot (piEngineForSpec), one streamed call.
 *   The slot's CATALOG model must take image input (`input` includes
 *   "image"); any other slot (a text-only strong model pinned as vision, or
 *   no vision slot at all) is unavailable without a call.
 *
 * AUDIO — Deepgram prerecorded listen, SYNCHRONOUS (nova-3 returns the whole
 *   transcript in one response). Clips longer than MAX_AUDIO_SECONDS are
 *   unavailable: a long file belongs to a callback flow this app has none of.
 *   A missing key or ANY refused status (401/403, or a 5xx the provider
 *   answers with) is unavailable: no retry, and the media row records the
 *   provider's reason (the strip then says the key was rejected, not "add a
 *   key"). A transport throw (no response at all) keeps the queue's retry.
 *
 * `visionOcrConfigured` / `cloudTranscriptionConfigured` let the media store
 * skip enqueueing work nothing can ever run.
 */

import fs from "node:fs";
import path from "node:path";
import { contentText, normalizeContext, type Message } from "@earendil-works/pi-ai";
import { piEngineForSpec, piModelForSpec, type PiEngine } from "../../../agent/models.ts";
import { effectiveSettings } from "../../stores.ts";
import { keyValue } from "../../keys.ts";

/** Deepgram's synchronous listen takes up to this much audio. */
export const MAX_AUDIO_SECONDS = 300;

const DEEPGRAM_LISTEN = "https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&punctuate=true";
const OCR_TIMEOUT_MS = 180_000;
const ASR_TIMEOUT_MS = 600_000;

const OCR_PROMPT =
	"Transcribe every word of text visible in this image, verbatim, in reading order " +
	"(top to bottom, left to right). Keep line breaks between blocks of text. " +
	"Do not describe the image, do not translate, do not add commentary. " +
	"If there is no readable text, answer with an empty string.";

export type CloudMediaOutcome =
	| { state: "done"; text: string; durationMs: number }
	| { state: "unavailable"; reason: string };

/** What Deepgram's listen response carries (only the fields we read). */
interface DeepgramResponse {
	results?: {
		channels?: Array<{
			alternatives?: Array<{ transcript?: string }>;
		}>;
	};
	metadata?: { duration?: number };
}

let visionEngineForTest: (() => PiEngine | null) | undefined;

/** Test seam: replace the vision engine (the catalog and the network never
 *  run in tests). Pass undefined to restore the production lookup. */
export function setVisionEngineForTest(engine: (() => PiEngine | null) | undefined): void {
	visionEngineForTest = engine;
}

/** The WAV's own declared length (byte rate × data chunk), 0 when the
 *  header is not readable PCM — the media store guarantees 16 kHz mono
 *  PCM16 (`media-strip.ts`), so the header is the honest duration. */
function wavSeconds(bytes: Uint8Array): number {
	if (bytes.length < 44) return 0;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const byteRate = view.getUint32(28, true);
	const dataSize = view.getUint32(40, true);
	return byteRate === 0 ? 0 : dataSize / byteRate;
}

/** The vision slot's engine, or null when it is unset / not image-capable /
 *  its provider has no model there. */
function visionEngine(): PiEngine | null {
	if (visionEngineForTest !== undefined) return visionEngineForTest();
	const slot = effectiveSettings().models.vision;
	if (slot === null) return null;
	const model = piModelForSpec({ provider: slot.provider, id: slot.id });
	if (model === undefined || !model.input.includes("image")) return null;
	return piEngineForSpec({ provider: slot.provider, id: slot.id, thinkingLevel: "off" }, true);
}

/** True when OCR has an image-capable vision model (the enqueue gate). */
export function visionOcrConfigured(): boolean {
	return visionEngine() !== null;
}

/** True when a Deepgram key is stored (the enqueue gate). */
export function cloudTranscriptionConfigured(): boolean {
	return (keyValue("DEEPGRAM_API_KEY") ?? "").trim() !== "";
}

/** One image → its verbatim text. */
export async function ocrViaCloud(filePath: string, mime: string): Promise<CloudMediaOutcome> {
	let engine: PiEngine;
	try {
		const resolved = visionEngine();
		if (resolved === null) {
			return { state: "unavailable", reason: "no image-capable vision model is configured" };
		}
		engine = resolved;
	} catch (error) {
		// A catalog/build failure is configuration, not a provider hiccup.
		return {
			state: "unavailable",
			reason: `vision model unavailable: ${error instanceof Error ? error.message : String(error)}`,
		};
	}

	const data = fs.readFileSync(filePath).toString("base64");
	const messages: Message[] = [
		{
			role: "user",
			content: [
				{ type: "text", text: OCR_PROMPT },
				{ type: "image", data, mimeType: mime },
			],
			timestamp: Date.now(),
		},
	];
	const stream = engine.streamFn(
		engine.model,
		normalizeContext({ messages, tools: [] }),
		{ signal: AbortSignal.timeout(OCR_TIMEOUT_MS) } as never,
	);
	for await (const event of stream) {
		if (event.type === "done") {
			return { state: "done", text: contentText(event.message.content).trim(), durationMs: 0 };
		}
		if (event.type === "error") {
			throw new Error(event.error.errorMessage ?? "the vision model call failed");
		}
	}
	throw new Error("the vision model stream ended without a result");
}

/** Audio → its synchronous Deepgram transcript. */
export async function transcribeViaCloud(filePath: string): Promise<CloudMediaOutcome> {
	const key = (keyValue("DEEPGRAM_API_KEY") ?? "").trim();
	if (key === "") return { state: "unavailable", reason: "no Deepgram key is configured" };

	const bytes = fs.readFileSync(filePath);
	if (wavSeconds(bytes) > MAX_AUDIO_SECONDS) {
		return { state: "unavailable", reason: `audio longer than ${MAX_AUDIO_SECONDS} s` };
	}

	const response = await fetch(DEEPGRAM_LISTEN, {
		method: "POST",
		headers: {
			authorization: `Token ${key}`,
			"content-type": mimeFor(filePath),
		},
		body: bytes,
		signal: AbortSignal.timeout(ASR_TIMEOUT_MS),
	});
	if (response.status === 401 || response.status === 403) {
		return { state: "unavailable", reason: `Deepgram rejected the key (${response.status})` };
	}
	if (!response.ok) {
		// The key WAS stored and the provider answered — "add a key" would be
		// wrong advice; the state names what the provider said instead.
		// ANY refused status (a stored key the provider will not take) is
		// unavailable with the status — never a retry loop that ends with no
		// explanation, and never "add a key" over a key that exists.
		return { state: "unavailable", reason: `Deepgram rejected the request (${response.status})` };
	}
	const payload = (await response.json()) as DeepgramResponse;
	const text = payload.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "";
	// Deepgram reports the decoded duration; a missing value stays 0 (the
	// media store records duration_ms null rather than guessing from bytes:
	// a 300 s listen can still be a longer clip at a higher sample rate).
	const duration = payload.metadata?.duration;
	const durationMs =
		typeof duration === "number" && Number.isFinite(duration) && duration > 0
			? Math.round(duration * 1000)
			: 0;
	return { state: "done", text, durationMs };
}

/** The stored attachment's MIME from its extension (media.ts's allowlist). */
function mimeFor(filePath: string): string {
	const ext = path.extname(filePath).toLowerCase();
	if (ext === ".webm") return "audio/webm";
	if (ext === ".wav") return "audio/wav";
	return "application/octet-stream";
}
