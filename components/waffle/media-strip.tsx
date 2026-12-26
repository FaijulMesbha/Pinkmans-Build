"use client";

/**
 * THE MEDIA STRIP (segment 07, design §7.4, §8.5) — the attachments of one
 * entry or task: thumbnails for images, a player for audio, the OCR text
 * fold once the cloud job fills it (or the honest reason it cannot), and a
 * remove button.
 *
 * The strip never sees a filesystem path. Every byte comes back through
 * `GET /api/waffle/media/<id>` (this route is the only reader of the host's
 * media directory), so it works identically in the web UI and over the
 * remote door — no desktop-only URL, no absolute path.
 *
 * BIDI (segment 22, L3): the OCR text and the transcript are READER text
 * that may be Arabic, so each fold's paragraph carries `dir="auto"` — the
 * words right-align inside the fold while the chrome around them ("Text",
 * "Transcript", the thumbnail) stays LTR.
 *
 * The two browser-side media primitives also live here because they are the
 * media feature's pure centre:
 *
 *  - `downscaleSize` is the ≤2048 px arithmetic the capture dialog applies
 *    before `canvas.toBlob` re-encodes a photo to JPEG (design §7.4: no
 *    `sharp`, no server-side image processing).
 *  - `encodeWavPcm16` wraps the browser's 16 kHz mono PCM chunks in a
 *    canonical WAV header (design §7.4: the host needs no `ffmpeg`).
 *    Segment 19's Android audio capture reuses this exact header layout.
 */

import { XIcon } from "lucide-react";
import type { EntryMedia } from "@/src/core";

/** Where a media id is fetched from (inline display). */
export function mediaUrl(id: string): string {
	return `/api/waffle/media/${encodeURIComponent(id)}`;
}

/** The list route: one owner's rows plus the cloud gates (see MediaListBody). */
export function mediaListUrl(ownerType: "entry" | "task", ownerId: string): string {
	return `/api/waffle/media?ownerType=${ownerType}&ownerId=${encodeURIComponent(ownerId)}`;
}

/** The same bytes as a download (`Content-Disposition: attachment`). */
export function mediaDownloadUrl(id: string): string {
	return `${mediaUrl(id)}?download=1`;
}

/** The gates `GET /api/waffle/media` answers beside the rows (cloud wave). */
export interface MediaMlFlags {
	ocr?: boolean;
	transcript?: boolean;
}

/** The list route's answer: the owner's rows plus the gates, so a row with
 *  no text can say WHY. An older host's bare array still reads. */
export type MediaListBody = EntryMedia[] | { media?: EntryMedia[]; ml?: MediaMlFlags };

/** Store what the list route answered (see MediaListBody). */
export function adoptMedia(
	body: MediaListBody | null,
	setMedia: (rows: EntryMedia[]) => void,
	setMl: (flags: Required<MediaMlFlags>) => void,
): void {
	if (body === null) return;
	if (Array.isArray(body)) {
		setMedia(body);
		return;
	}
	if (Array.isArray(body.media)) setMedia(body.media);
	setMl({ ocr: body.ml?.ocr === true, transcript: body.ml?.transcript === true });
}

/** The design's upload ceiling for photos (design §7.4). */
export const DOWNSCALE_MAX_EDGE = 2048;

/**
 * The dimensions a photo is drawn at: the longest edge capped at `maxEdge`,
 * the aspect ratio kept, never upscaled. Pure — the canvas does the drawing,
 * this decides the size.
 */
export function downscaleSize(
	width: number,
	height: number,
	maxEdge = DOWNSCALE_MAX_EDGE,
): { width: number; height: number } {
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
		return { width: 0, height: 0 };
	}
	const scale = Math.min(1, maxEdge / Math.max(width, height));
	return {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale)),
	};
}

function writeAscii(view: DataView, offset: number, text: string): void {
	for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

/**
 * Encode 16-bit PCM chunks as a canonical mono WAV: 44-byte RIFF header,
 * `sampleRate` (default 16 kHz — the rate the browser's capture graph runs
 * at), little-endian samples. Chunks are concatenated in arrival order.
 */
export function encodeWavPcm16(
	chunks: readonly Int16Array[],
	sampleRate = 16_000,
): Uint8Array<ArrayBuffer> {
	const sampleCount = chunks.reduce((total, chunk) => total + chunk.length, 0);
	const dataBytes = sampleCount * 2;
	const buffer = new ArrayBuffer(44 + dataBytes);
	const view = new DataView(buffer);

	writeAscii(view, 0, "RIFF");
	view.setUint32(4, 36 + dataBytes, true);
	writeAscii(view, 8, "WAVE");
	writeAscii(view, 12, "fmt ");
	view.setUint32(16, 16, true); // PCM fmt chunk size
	view.setUint16(20, 1, true); // linear PCM
	view.setUint16(22, 1, true); // mono
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true); // byte rate
	view.setUint16(32, 2, true); // block align
	view.setUint16(34, 16, true); // bits per sample
	writeAscii(view, 36, "data");
	view.setUint32(40, dataBytes, true);

	let offset = 44;
	for (const chunk of chunks) {
		for (let i = 0; i < chunk.length; i++) {
			view.setInt16(offset, chunk[i]!, true);
			offset += 2;
		}
	}
	return new Uint8Array(buffer);
}

/** "0:07" — a voice note's length, mono chrome. */
export function formatDuration(seconds: number): string {
	const safe = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0;
	return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

/** Why a row carries no text yet — the cloud-wave vocabulary: no image-
 *  capable vision model, no Deepgram key, a stored key the provider
 *  rejected (the row's recorded reason), or a call that failed. */
export function mediaMlStatus(
	row: EntryMedia,
	ocrConfigured: boolean,
	transcribeConfigured: boolean,
): { testid: string; text: string } | null {
	if (row.kind === "image") {
		// A recordable state's ocrText is words; an unavailable row's is its
		// recorded REASON (a stored-but-rejected key, an oversize clip).
		const reason = row.ocrState === "unavailable" ? row.ocrText : null;
		if (row.ocrText !== null && row.ocrText !== "" && reason === null) return null;
		if (row.ocrState === "pending" || row.ocrState === "running") {
			return { testid: "media-ocr-pending", text: "Reading text…" };
		}
		if (row.ocrState === "failed") return { testid: "media-ocr-unavailable", text: "Reading text failed." };
		if (reason !== null && reason !== "") {
			// Name the provider's reason instead of asking for a model that
			// may already exist.
			return { testid: "media-ocr-unavailable", text: `Text unavailable — ${reason}` };
		}
		if (row.ocrState === "unavailable" || !ocrConfigured) {
			return { testid: "media-ocr-unavailable", text: "No text — add a vision model in Settings → Agent." };
		}
		return null;
	}
	if (row.kind === "audio") {
		if (row.transcript !== null && row.transcript !== "") return null;
		if (row.ocrState === "pending" || row.ocrState === "running") {
			return { testid: "media-transcript-pending", text: "Transcribing…" };
		}
		if (row.ocrState === "failed") return { testid: "media-transcript-unavailable", text: "Transcription failed." };
		if (row.ocrState === "no_speech") return { testid: "media-transcript-empty", text: "No speech detected." };
		if (row.ocrState === "unavailable") {
			// The recorded reason (ocrText — media.ts keeps it for unavailable
			// rows) says whether the key was rejected or none is stored.
			return {
				testid: "media-transcript-unavailable",
				text:
					row.ocrText !== null && row.ocrText !== ""
						? `Transcription failed — ${row.ocrText}`
						: "No transcript — add a Deepgram key in Settings → Providers.",
			};
		}
		if (!transcribeConfigured) {
			return { testid: "media-transcript-unavailable", text: "No transcript — add a Deepgram key in Settings → Providers." };
		}
	}
	return null;
}

export function MediaStrip({
	media,
	onRemove,
	ocrConfigured = false,
	transcribeConfigured = false,
}: {
	media: readonly EntryMedia[];
	onRemove?: (id: string) => void;
	/** Server truth (`visionOcrConfigured()` / `cloudTranscriptionConfigured()`)
	 *  — a row with no text says WHY. Defaults to off: never claim a feature
	 *  the caller did not confirm. */
	ocrConfigured?: boolean;
	transcribeConfigured?: boolean;
}) {
	if (media.length === 0) return null;

	return (
		<div data-testid="media-strip" className="flex flex-wrap gap-2">
			{media.map((row) => (
				<div
					key={row.id}
					data-testid="media-item"
					data-kind={row.kind}
					className="group relative flex max-w-full flex-col gap-1 rounded-sm border border-border/60 bg-card/40 p-1"
				>
					{row.kind === "audio" ? (
						<audio
							controls
							preload="none"
							src={mediaUrl(row.id)}
							aria-label="Voice note"
							className="h-8 w-56 max-w-full"
						/>
					) : (
						<a
							href={mediaUrl(row.id)}
							target="_blank"
							rel="noreferrer"
							className="block size-16 overflow-hidden rounded-sm bg-muted"
							aria-label="Open attachment"
						>
							{/* The host already stores the exact bytes; next/image
							    would decode them server-side (forbidden: no
							    server-side image processing, design §7.4). */}
							{/* eslint-disable-next-line @next/next/no-img-element */}
							<img
								src={mediaUrl(row.id)}
								alt="Attachment"
								loading="lazy"
								className="size-16 object-cover"
							/>
						</a>
					)}

					{(() => {
						const status = mediaMlStatus(row, ocrConfigured, transcribeConfigured);
						return status === null ? null : (
							<span
								data-testid={status.testid}
								className="max-w-56 text-[10px] uppercase tracking-wider text-muted-foreground/50"
							>
								{status.text}
							</span>
						);
					})()}

					{row.ocrText !== null && row.ocrText !== "" ? (
						<details data-testid="media-ocr" className="max-w-56 text-[11px] text-muted-foreground">
							<summary className="cursor-pointer uppercase tracking-wider text-muted-foreground/60">
								Text
							</summary>
							<p className="mt-1 whitespace-pre-wrap text-foreground/80" dir="auto">
								{row.ocrText}
							</p>
						</details>
					) : null}

					{row.transcript !== null && row.transcript !== "" ? (
						<details data-testid="media-transcript" className="max-w-56 text-[11px] text-muted-foreground">
							<summary className="cursor-pointer uppercase tracking-wider text-muted-foreground/60">
								Transcript
							</summary>
							<p className="mt-1 whitespace-pre-wrap text-foreground/80" dir="auto">
								{row.transcript}
							</p>
						</details>
					) : null}

					{onRemove !== undefined ? (
						<button
							type="button"
							data-testid="media-remove"
							aria-label="Remove attachment"
							onClick={() => onRemove(row.id)}
							className="absolute right-0 top-0 rounded-sm bg-background/80 p-0.5 text-muted-foreground/60 opacity-0 transition-opacity hover:text-red-400 focus:opacity-100 group-hover:opacity-100"
						>
							<XIcon className="size-3" />
						</button>
					) : null}
				</div>
			))}
		</div>
	);
}
