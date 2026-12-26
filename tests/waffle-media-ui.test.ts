/**
 * Segment 07 · task 07.2 — the browser side of attachments.
 *
 * The project's component tests are SSR renders plus pure-contract pins (no
 * DOM), so the parts of the media UI that can be proven without a browser
 * live here: the ≤2048 px downscale arithmetic, the 16 kHz mono WAV encoder
 * (segment 19 reuses its header layout), the media strip's thumbnails /
 * remove button / OCR fold, and the drawer's media slot.
 *
 * The canvas re-encode itself (`canvas.toBlob`) and the mic graph are
 * browser-only; they are wired in capture-dialog and smoke-tested manually,
 * exactly like the rest of the repo's Web Audio code.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	DOWNSCALE_MAX_EDGE,
	MediaStrip,
	downscaleSize,
	encodeWavPcm16,
	mediaMlStatus,
	mediaUrl,
} from "../components/waffle/media-strip.tsx";
import { EntryDrawer } from "../components/waffle/entry-drawer.tsx";
import type { Entry, EntryMedia } from "../src/core/index.ts";

const media = (over: Partial<EntryMedia> = {}): EntryMedia => ({
	id: "01KAAAAAABBBBBBBBBBB",
	ownerType: "entry",
	ownerId: "entry-1",
	kind: "image",
	path: "2026/11/01KAAAAAABBBBBBBBBBB.png",
	mime: "image/png",
	bytes: 1234,
	durationMs: null,
	ocrText: null,
	transcript: null,
	ocrState: "pending",
	createdAt: "2026-11-01T02:00:00.000Z",
	...over,
});

const entry = (over: Partial<Entry> = {}): Entry => ({
	id: "entry-1",
	kind: "note",
	title: "The whiteboard",
	body: "A page of notes.",
	why: null,
	collectionId: null,
	source: "web",
	createdAt: "2026-11-01T02:00:00.000Z",
	updatedAt: "2026-11-01T02:00:00.000Z",
	archivedAt: null,
	pinned: false,
	meta: {},
	...over,
});

function tagOf(html: string, testid: string): string {
	const i = html.indexOf(`data-testid="${testid}"`);
	assert.ok(i >= 0, `missing ${testid}`);
	return html.slice(html.lastIndexOf("<", i), html.indexOf(">", i) + 1);
}

describe("downscaleSize", () => {
	it("caps the longest edge at 2048 px, keeping the aspect ratio", () => {
		assert.deepEqual(downscaleSize(4096, 2048), { width: 2048, height: 1024 });
		assert.deepEqual(downscaleSize(3000, 6000), { width: 1024, height: 2048 });
		assert.deepEqual(downscaleSize(4000, 1000), { width: 2048, height: 512 });
	});

	it("never upscales a small image", () => {
		assert.deepEqual(downscaleSize(1024, 768), { width: 1024, height: 768 });
		assert.deepEqual(downscaleSize(1, 1), { width: 1, height: 1 });
		assert.equal(DOWNSCALE_MAX_EDGE, 2048);
	});
});

describe("encodeWavPcm16", () => {
	function view(bytes: Uint8Array): DataView {
		return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}

	it("writes a canonical 16 kHz mono 16-bit PCM WAV", () => {
		const samples = new Int16Array([0, 1, -1, 32767, -32768]);
		const wav = encodeWavPcm16([samples]);
		const dv = view(wav);
		const ascii = (start: number, length: number) =>
			String.fromCharCode(...wav.slice(start, start + length));

		assert.equal(ascii(0, 4), "RIFF");
		assert.equal(dv.getUint32(4, true), 36 + samples.byteLength);
		assert.equal(ascii(8, 4), "WAVE");
		assert.equal(ascii(12, 4), "fmt ");
		assert.equal(dv.getUint32(16, true), 16, "PCM fmt chunk");
		assert.equal(dv.getUint16(20, true), 1, "linear PCM");
		assert.equal(dv.getUint16(22, true), 1, "mono");
		assert.equal(dv.getUint32(24, true), 16_000);
		assert.equal(dv.getUint32(28, true), 32_000, "byte rate = rate × 2");
		assert.equal(dv.getUint16(32, true), 2, "block align");
		assert.equal(dv.getUint16(34, true), 16, "bits per sample");
		assert.equal(ascii(36, 4), "data");
		assert.equal(dv.getUint32(40, true), samples.byteLength);
		assert.deepEqual(new Int16Array(wav.buffer, wav.byteOffset + 44, samples.length), samples);
		assert.equal(wav.byteLength, 44 + samples.byteLength);
	});

	it("concatenates chunks in order and tolerates silence/empty input", () => {
		const first = new Int16Array([1, 2]);
		const second = new Int16Array([-3, 4, 5]);
		const wav = encodeWavPcm16([first, new Int16Array(0), second]);
		assert.deepEqual(
			new Int16Array(wav.buffer, wav.byteOffset + 44, 5),
			new Int16Array([1, 2, -3, 4, 5]),
		);
		assert.equal(encodeWavPcm16([]).byteLength, 44);
	});
});

describe("MediaStrip (SSR)", () => {
	it("renders one thumbnail per image plus an audio element, all through the media route", () => {
		const rows = [
			media({ id: "01KAAAAAAAAAAAAAAAAA" }),
			media({ id: "01KBBBBBBBBBBBBBBBBB", kind: "audio", mime: "audio/wav", path: "2026/11/x.wav" }),
		];
		const html = renderToStaticMarkup(React.createElement(MediaStrip, { media: rows, onRemove: () => {} }));
		assert.equal((html.match(/data-testid="media-item"/g) ?? []).length, 2);
		assert.ok(html.includes(`src="${mediaUrl(rows[0]!.id)}"`));
		assert.ok(html.includes("<img"), "image thumbnail");
		assert.ok(html.includes("<audio"), "audio player");
		assert.ok(html.includes(mediaUrl(rows[1]!.id)));
		assert.equal((html.match(/data-testid="media-remove"/g) ?? []).length, 2);
	});

	it("shows the OCR text fold once the cloud job fills it", () => {
		const html = renderToStaticMarkup(
			React.createElement(MediaStrip, {
				media: [
					media({ id: "01KAAAAAAAAAAAAAAAAA", ocrState: "done", ocrText: "Photosynthesis notes" }),
				],
			}),
		);
		assert.ok(html.includes('data-testid="media-ocr"'));
		assert.ok(html.includes("Photosynthesis notes"));
		assert.ok(!html.includes('data-testid="media-ocr-unavailable"'));
	});

	it("an in-flight row says so, and an idle row without a vision model says why", () => {
		const pending = renderToStaticMarkup(
			React.createElement(MediaStrip, {
				media: [media({ id: "01KAAAAAAAAAAAAAAAAA", ocrState: "running" })],
				ocrConfigured: true,
			}),
		);
		assert.ok(pending.includes('data-testid="media-ocr-pending"'));
		assert.ok(pending.includes("Reading text…"));

		const offline = renderToStaticMarkup(
			React.createElement(MediaStrip, {
				media: [media({ id: "01KAAAAAAAAAAAAAAAAA", ocrState: "done" })],
			}),
		);
		assert.ok(offline.includes('data-testid="media-ocr-unavailable"'));
		assert.ok(offline.includes("add a vision model"));
	});

	it("a voice note without a Deepgram key says why there is no transcript", () => {
		const offline = renderToStaticMarkup(
			React.createElement(MediaStrip, {
				media: [media({ id: "01KBBBBBBBBBBBBBBBBB", kind: "audio", mime: "audio/wav", ocrState: "done" })],
			}),
		);
		assert.ok(offline.includes('data-testid="media-transcript-unavailable"'));
		assert.ok(offline.includes("add a Deepgram key"));

		const working = renderToStaticMarkup(
			React.createElement(MediaStrip, {
				media: [media({ id: "01KBBBBBBBBBBBBBBBBB", kind: "audio", mime: "audio/wav", ocrState: "running" })],
				transcribeConfigured: true,
			}),
		);
		assert.ok(working.includes('data-testid="media-transcript-pending"'));
		assert.ok(!working.includes('data-testid="media-transcript-unavailable"'));
	});

	it("a stored key the provider rejected names the reason, not 'add a key'", () => {
		const rejected = renderToStaticMarkup(
			React.createElement(MediaStrip, {
				media: [
					media({
						id: "01KBBBBBBBBBBBBBBBBB",
						kind: "audio",
						mime: "audio/wav",
						ocrState: "unavailable",
						ocrText: "Deepgram rejected the key (401)",
					}),
				],
				transcribeConfigured: false,
			}),
		);
		assert.ok(rejected.includes('data-testid="media-transcript-unavailable"'));
		assert.ok(rejected.includes("Transcription failed — Deepgram rejected the key (401)"));
		assert.ok(!rejected.includes("add a Deepgram key"), "never asks for a key that is stored");

		const noKey = renderToStaticMarkup(
			React.createElement(MediaStrip, {
				media: [media({ id: "01KBBBBBBBBBBBBBBBBB", kind: "audio", mime: "audio/wav", ocrState: "unavailable" })],
			}),
		);
		assert.ok(noKey.includes("add a Deepgram key"), "no key stored: the old advice stands");
	});

	it("a recorded vision reason is available to the strip, and an idle row still asks for a model", () => {
		const base = media({ id: "01KAAAAAAAAAAAAAAAAA", kind: "image", ocrState: "unavailable", ocrText: null });
		// The recorded reason wins over the "add a model" copy (the audio rule).
		assert.equal(
			mediaMlStatus({ ...base, ocrText: "no image-capable vision model is configured" }, false, false)?.text,
			"Text unavailable — no image-capable vision model is configured",
		);
		// No recorded reason: nothing could read the photo, the advice stands.
		assert.ok(mediaMlStatus(base, false, false)?.text.includes("add a vision model"));
		assert.equal(mediaMlStatus(media({ id: "01KAAAAAAAAAAAAAAAAA", kind: "image", ocrState: "running" }), true, false)?.testid, "media-ocr-pending");
	});

	it("mediaMlStatus is the pure rule behind the strip", () => {
		const image = media({ id: "01KAAAAAAAAAAAAAAAAA", ocrState: "unavailable" });
		assert.equal(mediaMlStatus(image, true, false)?.testid, "media-ocr-unavailable");
		assert.equal(mediaMlStatus({ ...image, ocrState: "pending" }, false, false)?.testid, "media-ocr-pending");
		assert.equal(mediaMlStatus({ ...image, ocrState: "done" }, true, false), null, "no text, nothing running");

		const audio = media({ id: "01KCCCCCCCCCCCCCCCCC", kind: "audio", ocrState: "no_speech" });
		const empty = mediaMlStatus(audio, false, true);
		assert.equal(empty?.testid, "media-transcript-empty", "silent clip: not a provider problem");
		assert.ok(!/Deepgram/u.test(empty?.text ?? ""), "never blames the key that worked");
	});

	it("renders nothing at all when there is no media", () => {
		assert.equal(
			renderToStaticMarkup(React.createElement(MediaStrip, { media: [] })),
			"",
		);
	});
});

describe("EntryDrawer media slot (SSR)", () => {
	it("renders the attached photos inside the drawer", () => {
		const rows = [media({ id: "01KAAAAAAAAAAAAAAAAA" })];
		const html = renderToStaticMarkup(
			React.createElement(EntryDrawer, { entry: entry(), media: rows }),
		);
		assert.ok(html.includes('data-testid="entry-drawer-media"'));
		assert.ok(html.includes('data-testid="media-strip"'));
		assert.ok(html.includes(mediaUrl(rows[0]!.id)));
	});

	it("keeps the drawer quiet when the entry has no attachments", () => {
		const html = renderToStaticMarkup(React.createElement(EntryDrawer, { entry: entry() }));
		assert.ok(!html.includes('data-testid="entry-drawer-media"'));
	});
});
