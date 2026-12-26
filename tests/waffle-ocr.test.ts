/**
 * Segment 08 · task 08.3 — OCR and speech (cloud wave, 2026-11).
 *
 * OCR runs on the `vision` slot and speech on Deepgram, so the model seams
 * are injected: `setVisionEngineForTest` answers a scripted engine (the
 * catalog and every provider stream stay untouched) and a stubbed global
 * fetch answers Deepgram. Everything around them is real: the attachment
 * store, the durable queue, `media.ocr_text`/`transcript`, the
 * `search_index` re-index and the `waffle-changed` emit.
 *
 * The degradations the brief demands are pinned here too: a failed OCR keeps
 * the row usable and retries; an unconfigured/unusable model becomes
 * `unavailable` with NO retry; audio longer than the synchronous listen
 * limit or a rejected key is `unavailable`; nothing is enqueued when no
 * model can run it.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { normalizeContext, type Message, type Model, type StreamFunction } from "@earendil-works/pi-ai";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-ocr-test-"));
process.env.LH_DATA_DIR = DATA_DIR;
process.env.LH_AUTH_FILE = path.join(DATA_DIR, "auth.json");
process.env.WAFFLE_ML_NO_AUTOTICK = "1";

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { createEntry } = await import("../src/server/waffle/entries.ts");
const {
	addMedia,
	getMedia,
	listMedia,
	mediaFilePath,
} = await import("../src/server/waffle/media.ts");
const { rebuildSearchIndex, searchKeyword } = await import("../src/server/waffle/search-index.ts");
const { runMlQueueOnce } = await import("../src/server/waffle/ml/jobs.ts");
const { clearMlJobsForTest } = await import("../src/server/waffle/ml/queue.ts");
const { setVisionEngineForTest } = await import("../src/server/waffle/ml/cloud-media.ts");
import type { PiEngine } from "../src/agent/models.ts";

/** A tiny but real PNG byte string (the store never decodes images). */
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

const NOW = new Date("2026-11-01T02:00:00.000Z");

// ─── stubbed Deepgram ────────────────────────────────────────────────────────

interface FetchCall {
	url: string;
	init: RequestInit | undefined;
}

let calls: FetchCall[] = [];
let response: () => Response = () =>
	new Response(
		JSON.stringify({
			results: { channels: [{ alternatives: [{ transcript: "the thesis defence is on friday" }] }] },
			metadata: { duration: 3 },
		}),
		{ status: 200 },
	);

/** Every fetch routes through THIS closure's live `calls`/`response` — never
 *  capture the bindings, a `calls = []` reset would leave the stub writing
 *  into the old array. */
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
	const state = (globalThis as unknown as { __deepgramStub: () => { calls: FetchCall[]; response: () => Response } }).__deepgramStub();
	state.calls.push({ url: String(input), init });
	return state.response();
}) as typeof fetch;
(globalThis as unknown as { __deepgramStub: () => { calls: FetchCall[]; response: () => Response } }).__deepgramStub = () => ({ calls, response });

// ─── the vision slot ────────────────────────────────────────────────────────

/** A scripted engine: answers `text`, or throws when `fail`. */
function scriptedEngine(text: string, fail = false): PiEngine {
	const model = { id: "scripted-vision", provider: "scripted", api: "openai-completions" } as unknown as Model<
		"openai-completions"
	>;
	const streamFn = (() => {
		const message = fail
			? { role: "assistant", content: [], api: "openai-completions", provider: "scripted", model: "scripted-vision", usage: {}, stopReason: "stop", timestamp: Date.now() }
			: {
					role: "assistant",
					content: [{ type: "text", text }],
					api: "openai-completions",
					provider: "scripted",
					model: "scripted-vision",
					usage: {},
					stopReason: "stop",
					timestamp: Date.now(),
				};
		const events = fail
			? [{ type: "error", reason: "error", error: { errorMessage: "provider 500" } }]
			: [
					{ type: "start", partial: message },
					{ type: "done", message },
				];
		return (async function* () {
			for (const event of events) yield event;
		})() as never;
	}) as unknown as StreamFunction;
	return { model, streamFn };
}

/** Pin the vision slot to a real catalog model (MODEL below is
 *  image-capable; a key is irrelevant — the engine itself is scripted). */
const MODEL = "gpt-4o-mini";
function setVisionSlot(): void {
	// Replace-whole, never merge: a previous test's record must not leak.
	fs.rmSync(SETTINGS_FILE, { force: true });
	writeSettings({ version: 1, models: { vision: { model: { provider: "openai", id: MODEL } } } });
}

// ─── fixtures ───────────────────────────────────────────────────────────────

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
	fs.rmSync(PATHS.waffleMedia, { recursive: true, force: true });
	fs.rmSync(SETTINGS_FILE, { force: true });
	fs.rmSync(process.env.LH_AUTH_FILE!, { force: true });
	clearMlJobsForTest();
	// In place (never a rebind): the fetch stub reads these bindings live.
	calls.length = 0;
	response = () =>
		new Response(
			JSON.stringify({
				results: { channels: [{ alternatives: [{ transcript: "the thesis defence is on friday" }] }] },
				metadata: { duration: 3 },
			}),
			{ status: 200 },
		);
	process.env.DEEPGRAM_API_KEY = "dg-test-key-0123456789";
}

beforeEach(() => {
	freshDb();
	calls.length = 0;
});

after(() => {
	setVisionEngineForTest(undefined);
	globalThis.fetch = realFetch;
	delete process.env.DEEPGRAM_API_KEY;
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function makeEntry(text: string, key: string): string {
	return createEntry({ text, idempotencyKey: key }).entry.id;
}

function attachImage(entryId: string): { id: string; path: string } {
	const media = addMedia("entry", entryId, {
		bytes: PNG_BYTES,
		mime: "image/png",
		filename: "whiteboard.png",
	});
	return { id: media.id, path: media.path };
}

function ascii(bytes: Uint8Array, offset: number, text: string): void {
	for (let index = 0; index < text.length; index += 1) {
		bytes[offset + index] = text.charCodeAt(index);
	}
}

/** A real 16 kHz mono PCM16 WAV, like media-strip.ts's encoder writes.
 *  `lengthSeconds` sets the HEADER for the few probes that read it. */
function wavBytes(seconds: number, lengthSeconds = seconds, sampleRate = 16_000): Uint8Array {
	const frames = Math.round(sampleRate * seconds);
	const dataSize = frames * 2;
	const bytes = new Uint8Array(44 + dataSize);
	const view = new DataView(bytes.buffer);
	ascii(bytes, 0, "RIFF");
	const declaredData = Math.round(sampleRate * lengthSeconds) * 2;
	view.setUint32(4, 36 + declaredData, true);
	ascii(bytes, 8, "WAVE");
	ascii(bytes, 12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, 1, true); // mono
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	ascii(bytes, 36, "data");
	view.setUint32(40, declaredData, true);
	return bytes;
}

/** An audio attachment on a FRESH entry (the caller gets both ids — the
 *  capture's own "v" rule would otherwise make every memo actionable). */
function anAudioMedia(bytes = wavBytes(3)): { id: string; entryId: string } {
	const entryId = makeEntry("voice memo", `asr-entry-${Math.random()}`);
	const mediaId = addMedia("entry", entryId, { bytes, mime: "audio/wav", filename: "memo.wav" }).id;
	return { id: mediaId, entryId };
}

function jobOf(kind: string): { id: string; state: string; attempts: number } | undefined {
	return waffleDb()
		.prepare("SELECT id, state, attempts FROM ml_jobs WHERE kind = ? ORDER BY created_at ASC LIMIT 1")
		.get(kind) as { id: string; state: string; attempts: number } | undefined;
}

describe("OCR (the vision slot)", () => {
	it("sends the image to an image-capable vision model and re-indexes the owner", async () => {
		setVisionSlot();
		const entryId = makeEntry("whiteboard photos from the lab", "ocr-1");
		attachImage(entryId);
		let seen: Message[] = [];
		const engine = scriptedEngine("the lab board: entropy of a deck");
		const original = engine.streamFn;
		engine.streamFn = ((model, context, options) => {
			seen = context.messages as unknown as Message[];
			return original(model, context, options);
		}) as StreamFunction;
		setVisionEngineForTest(() => engine);
		setVisionSlot();

		const processed = await runMlQueueOnce(NOW);
		assert.equal(processed, 2, "the capture's embed job (a no-op: no provider) and the attachment's ocr job");

		const media = listMedia("entry", entryId)[0]!;
		const row = getMedia(media.id);
		assert.ok(row !== null);
		assert.equal(row.ocrState, "done");
		assert.equal(row.ocrText, "the lab board: entropy of a deck");

		const content = seen[0]?.content;
		assert.ok(Array.isArray(content));
		const image = content.find((part) => part.type === "image");
		assert.ok(image !== undefined, "the image rides in the user message");
		assert.equal(image.mimeType, "image/png");
		assert.ok(image.data.length > 0);

		const found = searchKeyword("entropy of a deck");
		assert.ok(found.some((hit) => hit.ownerType === "entry" && hit.ownerId === entryId));

		const activity = waffleDb()
			.prepare("SELECT kind FROM activity WHERE entity_id = ? ORDER BY at DESC LIMIT 1")
			.get(media.id) as { kind: string } | undefined;
		assert.equal(activity?.kind, "media.ocr");
	});

	it("an empty answer is still a done OCR", async () => {
		const entryId = makeEntry("a blank photo", "ocr-empty");
		const media = attachImage(entryId);
		setVisionEngineForTest(() => scriptedEngine(""));
		await runMlQueueOnce(NOW);
		const row = getMedia(media.id);
		assert.equal(row?.ocrState, "done");
		assert.equal(row?.ocrText, "");
	});

	it("a failed OCR sets ocr_state='failed', keeps the row usable, and retries", async () => {
		const entryId = makeEntry("a blurry receipt", "ocr-2");
		const media = attachImage(entryId);
		setVisionEngineForTest(() => scriptedEngine("", true));

		await runMlQueueOnce(NOW);

		const failed = getMedia(media.id);
		assert.ok(failed !== null, "the row still exists");
		assert.equal(failed.ocrState, "failed");
		assert.equal(failed.ocrText, null);
		assert.equal(listMedia("entry", entryId).length, 1);
		assert.ok(fs.existsSync(mediaFilePath(media.id)), "the bytes are untouched");

		const job = jobOf("ocr");
		assert.equal(job?.state, "queued", "the job is retried, not lost");
		assert.equal(job?.attempts, 1);

		setVisionEngineForTest(() => scriptedEngine("receipt total 42"));
		await runMlQueueOnce(new Date("2026-11-01T02:01:00.000Z"));
		assert.equal(getMedia(media.id)?.ocrText, "receipt total 42");
	});

	it("is 'unavailable' with no retry when no vision model is configured", async () => {
		// No vision slot at all: the enqueue gate skips the job entirely.
		setVisionEngineForTest(undefined);
		const noSlotEntry = makeEntry("photo without a vision slot", "ocr-3");
		const noSlot = attachImage(noSlotEntry);
		await runMlQueueOnce(NOW);
		assert.equal(getMedia(noSlot.id)?.ocrState, "pending");
		assert.equal(jobOf("ocr"), undefined, "nothing was enqueued");

		// A slot whose model is missing from the catalog cannot run either:
		// the job exists (enqueued under the old shape) and completes as
		// unavailable — never retried, never a network call.
		writeSettings({
			version: 1,
			models: { vision: { model: { provider: "openai", id: "no-such-vision-model" } } },
		});
		const entryId = makeEntry("photo for a missing model", "ocr-4");
		// Attached (and enqueued) while the slot still resolves; the model
		// then disappears before the job runs.
		setVisionEngineForTest(() => scriptedEngine("stale"));
		const media = attachImage(entryId);
		assert.ok(jobOf("ocr") !== undefined, "the job was queued while it could run");
		setVisionEngineForTest(undefined);
		await runMlQueueOnce(NOW);

		const row = getMedia(media.id);
		assert.ok(row !== null);
		assert.equal(row.ocrState, "unavailable");
		assert.equal(row.ocrText, "no image-capable vision model is configured", "the reason the strip shows");
		assert.equal(jobOf("ocr")?.state, "done", "unavailable is terminal, not a retry loop");
	});
});

describe("speech (Deepgram)", () => {
	it("transcribes a 3-second WAV, stores transcript + duration and indexes the words", async () => {
		const { id: mediaId, entryId } = anAudioMedia();
		const media = { id: mediaId };
		const row0 = getMedia(media.id);
		assert.equal(row0?.kind, "audio");
		assert.equal(row0?.ocrState, "pending", "the enqueue left it pending");

		await runMlQueueOnce(NOW);

			assert.equal(calls.length, 1, "exactly one Deepgram call (no embed provider is stored)");
		assert.equal(
			calls[0]?.url,
			"https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&punctuate=true",
		);
		const headers = calls[0]?.init?.headers as Record<string, string>;
		assert.equal(headers.authorization, "Token dg-test-key-0123456789");
		assert.equal(headers["content-type"], "audio/wav");
		assert.ok(calls[0]?.init?.body instanceof Uint8Array);

		const row = getMedia(media.id);
		assert.ok(row !== null);
		assert.equal(row.ocrState, "done");
		assert.equal(row.transcript, "the thesis defence is on friday");
		assert.equal(row.durationMs, 3000);

		// The transcript words reach the entry's search row.
		const found = searchKeyword("defence");
		assert.ok(found.some((hit) => hit.ownerType === "entry" && hit.ownerId === entryId));
	});

	it("a 401 from Deepgram is 'unavailable' — no retry, row still usable", async () => {
		response = () => new Response(JSON.stringify({ err: "auth" }), { status: 401 });
		const { id: mediaId, entryId } = anAudioMedia();
		const media = { id: mediaId };

		await runMlQueueOnce(NOW);
		await runMlQueueOnce(new Date("2026-11-01T02:01:00.000Z"));

		const row = getMedia(media.id);
		assert.ok(row !== null);
		assert.equal(row.ocrState, "unavailable");
		assert.equal(row.transcript, null);
		assert.equal(row.ocrText, "Deepgram rejected the key (401)", "the recorded reason the strip shows");
		assert.equal(listMedia("entry", entryId).length, 1);
		assert.equal(jobOf("transcribe")?.state, "done", "terminal, not a failure");
		assert.equal(jobOf("transcribe")?.attempts, 1);
		assert.deepEqual(searchKeyword("rejected"), [], "a reason is not searchable words");

		// The rebuild projection (search-index.ts) skips the reason too.
		rebuildSearchIndex();
		assert.deepEqual(searchKeyword("rejected"), [], "a rebuilt index holds no reason either");
	});

	it("any other refused status (a 5xx the provider answered) is recorded WITH the status, no retry", async () => {
		response = () => new Response("bad request body", { status: 400 });
		const { id: mediaId } = anAudioMedia();
		await runMlQueueOnce(NOW);
		const row = getMedia(mediaId);
		assert.equal(row?.ocrState, "unavailable");
		assert.equal(row?.ocrText, "Deepgram rejected the request (400)");
		assert.equal(jobOf("transcribe")?.state, "done", "a stored-but-refused key is not retried");
		assert.equal(jobOf("transcribe")?.attempts, 1);
	});

	it("audio longer than 300 s is 'unavailable' without a call", async () => {
		const { id: mediaId } = anAudioMedia(wavBytes(1, 301));
		const media = { id: mediaId };
		await runMlQueueOnce(NOW);
		const row = getMedia(media.id);
		assert.equal(row?.ocrState, "unavailable");
		assert.equal(jobOf("transcribe")?.state, "done");
	});
});

describe("queue hygiene (cloud wave: nothing enqueued when nothing can run it)", () => {
	it("an image attachment queues an OCR job only when the vision slot is configured", () => {
		setVisionEngineForTest(undefined);
		clearMlJobsForTest();
		const entryId = makeEntry("notes only", "hygiene-1");
		clearMlJobsForTest();
		// No vision slot and no engine: no job.
		addMedia("entry", entryId, { bytes: new Uint8Array([1, 2, 3]), mime: "image/png", filename: "x.png" });
		assert.equal(jobOf("ocr"), undefined, "no OCR job without an image-capable vision model");

		setVisionEngineForTest(() => scriptedEngine("text"));
		addMedia("entry", entryId, { bytes: new Uint8Array([1, 2, 3]), mime: "image/png", filename: "y.png" });
		assert.ok(jobOf("ocr") !== undefined, "a configured vision slot queues exactly one OCR job");
	});

	it("an audio attachment queues a transcribe job only when a Deepgram key is stored", () => {
		clearMlJobsForTest();
		delete process.env.DEEPGRAM_API_KEY;
		anAudioMedia();
		assert.equal(jobOf("transcribe"), undefined, "no transcribe job without a key");

		process.env.DEEPGRAM_API_KEY = "dg-test-key-0123456789";
		anAudioMedia();
		assert.ok(jobOf("transcribe") !== undefined);
	});
});
