"use client";

/**
 * THE CAPTURE DIALOG (segment 06, design §8.1, §12.3) — the habit surface:
 * one prose box, type chips, the parser's preview line, and Save. Opens from
 * the nav's Capture row, the gold +, `⌘⇧Space` (auto-detect) and `Q` (Task
 * chip preselected). The dialog is mounted ONCE by `CaptureProvider` at the
 * app frame (AppShell); triggers announce a window event — see the event
 * constants below. That keeps the dialog out of every page's tree and lets
 * segment 10's keyboard registry dispatch the same seam.
 *
 * THE SAVE IS OUTBOX-FIRST (design §8.1 step 1): the op is enqueued before
 * the POST, so a host that is away (or a connection that drops mid-request)
 * cannot lose the words. `drain` sends it immediately; a transient failure
 * leaves it queued for the offline badge, a 4xx parks it with its readable
 * message and the words are handed BACK to the textarea. Because the op's
 * idempotency key is minted once at enqueue, every retry returns the first
 * result instead of writing twice.
 *
 * POST-SAVE, NOTHING BLOCKS (design §8.1 step 6): a preference gets the
 * optional "What did you like about it?" line (a PATCH), and every save may
 * show a "seen before" strip — probed behind a feature check, because the
 * search route lands in segment 15. The 10-second `Saved · Undo` row undoes
 * a sent entry (hard delete) or pops an unsent op from the queue.
 *
 * ATTACHMENTS ARE STAGED, THEN UPLOADED (segment 07, design §7.4): a photo
 * is downscaled to ≤2048 px and re-encoded to JPEG in the browser before it
 * is queued here; a voice note is captured at 16 kHz mono and WAV-encoded in
 * JS (no `ffmpeg`, no `sharp`). Neither can attach before the entry exists,
 * so both ride with the save and upload afterwards against the new entry id
 * — an entry is valid the moment its words are saved, attachments follow
 * asynchronously (design §8.1). If the save only reached the outbox (the
 * host is away) the media is dropped with an honest line: the outbox carries
 * words, not bytes.
 *
 * The pure pieces (`capturePreview`, `previewLine`, `captureKeyAction`,
 * `prepareImageFile`, `uploadMediaFile`) are exported so behaviour is pinned
 * without a DOM, matching the project's SSR-test convention.
 * `sendOutboxOp`/`takeOutboxResult` live here because this file owns the
 * capture POST's wire contract; the offline badge imports them rather than
 * re-spelling the request.
 */

import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ImageIcon, MicIcon, XIcon } from "lucide-react";
import { useBackdropDismiss } from "@/components/backdrop-dismiss";
import {
	DOWNSCALE_MAX_EDGE,
	downscaleSize,
	encodeWavPcm16,
	formatDuration,
} from "@/components/waffle/media-strip";
import { TypeChips } from "@/components/waffle/type-chips";
import { cn } from "@/lib/utils";
import {
	drain,
	enqueue,
	newOutboxKey,
	remove,
	type OutboxOp,
	type OutboxSendResult,
} from "@/lib/outbox";
import {
	parseCapture,
	type Entry,
	type EntryKind,
	type EntryMedia,
	type ParsedCapture,
	type Task,
} from "@/src/core";

// ---------------------------------------------------------------------------
// The open seam
// ---------------------------------------------------------------------------

/** The open seam's four names. The nav (components/waffle/nav.tsx) exports
 *  the same strings for its own triggers; the test suite cross-checks the
 *  two declarations so they can never drift into the silent-⌘B class of bug
 *  the registry's `kbdEventForAction` was born from. */
export const WAFFLE_CAPTURE_EVENT = "lh:waffle-capture";
export const WAFFLE_QUICK_CAPTURE_EVENT = "lh:waffle-quick-add";
/** The keyboard registry's spelling (segment 10 dispatches these through
 *  `kbdEventForAction`): auto-detect and Task-preselected. */
export const WAFFLE_KBD_CAPTURE_EVENT = "lh:kbd-capture";
export const WAFFLE_KBD_QUICK_CAPTURE_EVENT = "lh:kbd-quick-add";

/** The zone every local scheduling decision uses (design §7.1). The server
 *  exports the same string from the entries store; components cannot import
 *  that barrel, so the constant is repeated here and in inbox-list. */
export const WAFFLE_TIME_ZONE = "Asia/Kuala_Lumpur";

/** The project/label vocabularies the preview needs to highlight a
 *  `#project` / `@label` token (segment 06's note: the props existed; the
 *  provider now feeds them). Segment 10's quick-add extension. */
export interface CaptureVocab {
	projects: { id: string; name: string }[];
	labels: { id: string; name: string }[];
}

interface NamedRow {
	id: string;
	name: string;
}

function namedRows(body: unknown): { id: string; name: string }[] {
	if (!Array.isArray(body)) return [];
	const rows: { id: string; name: string }[] = [];
	for (const row of body) {
		if (row === null || typeof row !== "object") continue;
		const { id, name } = row as Partial<NamedRow>;
		if (typeof id === "string" && typeof name === "string" && name !== "") {
			rows.push({ id, name });
		}
	}
	return rows;
}

/** Read the two vocabularies in parallel. A failed read is an empty
 *  vocabulary — the preview degrades to plain text, the capture never
 *  blocks (design §8.1: nothing blocks a save). */
export async function fetchCaptureVocab(fetchImpl: typeof fetch = fetch): Promise<CaptureVocab> {
	const read = async (url: string): Promise<unknown> => {
		try {
			const response = await fetchImpl(url, { cache: "no-store" });
			if (!response.ok) return null;
			return await response.json();
		} catch {
			return null;
		}
	};
	const [projects, labels] = await Promise.all([
		read("/api/waffle/projects?includeArchived=0"),
		read("/api/waffle/labels"),
	]);
	return { projects: namedRows(projects), labels: namedRows(labels) };
}

/** Mounts the dialog once and answers the four open events. */
export function CaptureProvider({ children }: { children: ReactNode }) {
	const [chip, setChip] = useState<EntryKind | null>(null);
	const [open, setOpen] = useState(false);
	const [vocab, setVocab] = useState<CaptureVocab>({ projects: [], labels: [] });

	useEffect(() => {
		const auto = () => {
			setChip(null);
			setOpen(true);
		};
		const quick = () => {
			setChip("capture");
			setOpen(true);
		};
		const listeners: [string, () => void][] = [
			[WAFFLE_CAPTURE_EVENT, auto],
			[WAFFLE_KBD_CAPTURE_EVENT, auto],
			[WAFFLE_QUICK_CAPTURE_EVENT, quick],
			[WAFFLE_KBD_QUICK_CAPTURE_EVENT, quick],
		];
		for (const [name, listener] of listeners) window.addEventListener(name, listener);
		return () => {
			for (const [name, listener] of listeners) window.removeEventListener(name, listener);
		};
	}, []);

	// One vocab read per open: the preview can name what the user typed
	// (`#math201` / `@campus`) without putting a fetch in the render path.
	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		void fetchCaptureVocab().then((next) => {
			if (!cancelled) setVocab(next);
		});
		return () => {
			cancelled = true;
		};
	}, [open]);

	return (
		<>
			{children}
			{open ? (
				<CaptureDialog
					chip={chip}
					projects={vocab.projects}
					labels={vocab.labels}
					onClose={() => setOpen(false)}
				/>
			) : null}
		</>
	);
}

// ---------------------------------------------------------------------------
// The preview line — pure, built from the parser (design §12.3)
// ---------------------------------------------------------------------------

export interface CapturePreviewOptions {
	now?: Date;
	timeZone?: string;
	projects?: { id: string; name: string }[];
	labels?: { id: string; name: string }[];
	smartDates?: boolean;
}

/** "Sat 8 Nov, 17:00" / "Sat 8 Nov" — the local day (and optional clock) of
 *  a UTC instant, in the app's one zone. */
export function formatDue(
	dueAt: string,
	hasTime: boolean,
	timeZone = WAFFLE_TIME_ZONE,
): string {
	const at = new Date(dueAt);
	if (Number.isNaN(at.getTime())) return dueAt;
	const day = new Intl.DateTimeFormat("en-GB", {
		timeZone,
		weekday: "short",
		day: "numeric",
		month: "short",
	}).format(at);
	if (!hasTime) return day;
	const clock = new Intl.DateTimeFormat("en-GB", {
		timeZone,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(at);
	return `${day}, ${clock}`;
}

/** The mono preview: parsed facts joined by " · ", in a fixed order — due,
 *  recurrence/project/label (the words the parser claimed, sliced from the
 *  input so `#math201` reads as typed), then the priority. Empty when the
 *  parser found nothing (auto-detect, plain note). */
export function previewLine(
	text: string,
	parsed: ParsedCapture,
	timeZone = WAFFLE_TIME_ZONE,
): string {
	const parts: string[] = [];
	if (parsed.dueAt !== null) parts.push(formatDue(parsed.dueAt, parsed.dueHasTime, timeZone));
	for (const token of parsed.tokens) {
		if (token.kind === "recurrence" || token.kind === "project" || token.kind === "label") {
			const slice = text.slice(token.start, token.end).trim();
			if (slice !== "") parts.push(slice);
		}
	}
	if (parsed.tokens.some((token) => token.kind === "priority")) {
		parts.push(`P${parsed.priority}`);
	}
	return parts.join(" · ");
}

/** Parse + format in one call — what the dialog renders under the box. */
export function capturePreview(
	text: string,
	options: CapturePreviewOptions = {},
): { parsed: ParsedCapture; line: string } {
	const timeZone = options.timeZone ?? WAFFLE_TIME_ZONE;
	const parsed = parseCapture(text, {
		now: options.now ?? new Date(),
		timeZone,
		projects: options.projects ?? [],
		labels: options.labels ?? [],
		smartDates: options.smartDates ?? true,
	});
	return { parsed, line: previewLine(text, parsed, timeZone) };
}

/** The keyboard contract, pure: Enter saves, Escape closes, Shift/⌘-Enter
 *  stays a newline, IME composition is never intercepted. */
export function captureKeyAction(event: {
	key: string;
	shiftKey?: boolean;
	metaKey?: boolean;
	ctrlKey?: boolean;
	altKey?: boolean;
	isComposing?: boolean;
}): "save" | "close" | null {
	if (event.isComposing === true) return null;
	if (event.key === "Escape") return "close";
	if (event.key !== "Enter") return null;
	if (event.shiftKey === true || event.metaKey === true || event.ctrlKey === true || event.altKey === true) {
		return null;
	}
	return "save";
}

// ---------------------------------------------------------------------------
// The capture POST — the outbox's transport for capture ops
// ---------------------------------------------------------------------------

/** What POST /api/waffle/entries answers (segment 05's CreateEntryResult). */
export interface SentCapture {
	entry: Entry;
	task: Task | null;
}

/** The last few sends, kept by idempotency key so the dialog can pick up the
 *  entry id for Undo even when the badge's drain (not ours) performed the
 *  send. Bounded: old keys are dropped, nothing accumulates. */
const recentSends = new Map<string, SentCapture>();
const RECENT_SEND_CAP = 20;

function rememberSend(key: string, sent: SentCapture): void {
	recentSends.set(key, sent);
	while (recentSends.size > RECENT_SEND_CAP) {
		const oldest = recentSends.keys().next().value;
		if (oldest === undefined) break;
		recentSends.delete(oldest);
	}
}

/** Take (and forget) the result one op produced, if it has been sent. */
export function takeOutboxResult(idempotencyKey: string): SentCapture | undefined {
	const sent = recentSends.get(idempotencyKey);
	recentSends.delete(idempotencyKey);
	return sent;
}

async function errorMessage(response: Response): Promise<string> {
	const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
	const message = body?.error;
	return typeof message === "string" && message !== "" ? message : `HTTP ${response.status}`;
}

/** Send one capture op. Network failure / 5xx / 408 / 429 are TRANSIENT
 *  (`retry: true`, the op stays queued); every other 4xx is permanent and
 *  parks the op with the server's readable message. */
export async function sendOutboxOp(op: OutboxOp): Promise<OutboxSendResult> {
	try {
		const response = await fetch("/api/waffle/entries", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"Idempotency-Key": op.idempotencyKey,
			},
			body: JSON.stringify({
				text: op.text,
				...(op.chip === null ? {} : { chip: op.chip }),
				...(op.source === undefined ? {} : { source: op.source }),
			}),
		});
		if (response.ok) {
			const body = (await response.json().catch(() => null)) as {
				entry?: Entry;
				task?: Task | null;
			} | null;
			if (body !== null && body.entry !== undefined) {
				const sent: SentCapture = { entry: body.entry, task: body.task ?? null };
				rememberSend(op.idempotencyKey, sent);
				return { ok: true, retry: false, result: sent };
			}
			return { ok: true, retry: false };
		}
		const message = await errorMessage(response);
		if (response.status === 408 || response.status === 429 || response.status >= 500) {
			return { ok: false, retry: true, message };
		}
		return { ok: false, retry: false, message };
	} catch {
		// fetch throws only on transport failure — the host is away.
		return { ok: false, retry: true, message: "offline" };
	}
}

/** The "seen before" probe (design §8.1 step 6): absent until segment 15
 *  ships search. A 404/!ok/throw all read as "no strip" — this never blocks
 *  a save and never invents a result. */
export async function fetchSeenBefore(
	text: string,
	fetchImpl: typeof fetch = fetch,
): Promise<{ title: string; snippet: string }[]> {
	try {
		const response = await fetchImpl(
			`/api/waffle/search?q=${encodeURIComponent(text)}&mode=meaning`,
		);
		if (!response.ok) return [];
		const body = (await response.json().catch(() => null)) as unknown;
		// The route answers grouped ({ tasks, entries, academic, materials });
		// a bare array is still accepted for an older server.
		const grouped = body as { tasks?: unknown[]; entries?: unknown[]; academic?: unknown[] };
		const list = Array.isArray(body)
			? body
			: [
					...(Array.isArray(grouped?.tasks) ? grouped.tasks : []),
					...(Array.isArray(grouped?.entries) ? grouped.entries : []),
					...(Array.isArray(grouped?.academic) ? grouped.academic : []),
				];
		const hits: { title: string; snippet: string }[] = [];
		for (const hit of list) {
			if (hit === null || typeof hit !== "object") continue;
			const title = (hit as { title?: unknown }).title;
			if (typeof title !== "string" || title.trim() === "") continue;
			const snippet = (hit as { snippet?: unknown }).snippet;
			hits.push({ title, snippet: typeof snippet === "string" ? snippet : "" });
			if (hits.length === 3) break;
		}
		return hits;
	} catch {
		return [];
	}
}

// ---------------------------------------------------------------------------
// Attachments — the browser's downscale/encode, then the media route
// ---------------------------------------------------------------------------

/** One file waiting for the save that will give it an owner. */
interface StagedMedia {
	key: string;
	kind: "image" | "audio";
	file: File;
	/** Voice notes only: the encoded length, for the little label. */
	seconds?: number;
}

/** The live mic graph of one recording (created under the click gesture). */
interface VoiceRecorder {
	context: AudioContext;
	stream: MediaStream;
	source: MediaStreamAudioSourceNode;
	worklet: AudioWorkletNode;
	chunks: Int16Array[];
}

/**
 * Downscale a chosen photo to ≤2048 px and re-encode it as JPEG in the
 * browser (design §7.4). No server-side image processing, no `sharp`: the
 * bytes that leave the page are already the bytes the host stores.
 */
export async function prepareImageFile(
	file: File,
	maxEdge = DOWNSCALE_MAX_EDGE,
): Promise<File> {
	const bitmap = await createImageBitmap(file);
	try {
		const { width, height } = downscaleSize(bitmap.width, bitmap.height, maxEdge);
		const canvas = document.createElement("canvas");
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext("2d");
		if (context === null) throw new Error("canvas is unavailable");
		context.drawImage(bitmap, 0, 0, width, height);
		const blob = await new Promise<Blob | null>((resolve) => {
			canvas.toBlob(resolve, "image/jpeg", 0.9);
		});
		if (blob === null) throw new Error("the image could not be encoded");
		return new File([blob], "photo.jpg", { type: "image/jpeg" });
	} finally {
		bitmap.close();
	}
}

/** POST one file to the media route with its own idempotency key. */
export async function uploadMediaFile(
	ownerType: "entry" | "task",
	ownerId: string,
	file: File,
	idempotencyKey: string,
): Promise<EntryMedia> {
	const form = new FormData();
	form.set("ownerType", ownerType);
	form.set("ownerId", ownerId);
	form.set("file", file);
	const response = await fetch("/api/waffle/media", {
		method: "POST",
		headers: { "Idempotency-Key": idempotencyKey },
		body: form,
	});
	if (!response.ok) throw new Error(await errorMessage(response));
	return (await response.json()) as EntryMedia;
}

// ---------------------------------------------------------------------------
// The portal wrapper
// ---------------------------------------------------------------------------

/** The centered overlay. Portaled to body; the body component is the
 *  SSR-testable frame (portals render nothing under renderToStaticMarkup). */
export function CaptureDialog({
	chip,
	projects = [],
	labels = [],
	onClose,
}: {
	chip: EntryKind | null;
	/** The vocabularies the preview highlights (segment 10's extension). */
	projects?: { id: string; name: string }[];
	labels?: { id: string; name: string }[];
	onClose: () => void;
}) {
	const backdropDismiss = useBackdropDismiss(onClose);
	if (typeof document === "undefined") return null;
	return createPortal(
		<div
			className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4"
			data-testid="capture-backdrop"
			{...backdropDismiss}
		>
			<CaptureDialogBody chip={chip} projects={projects} labels={labels} onClose={onClose} />
		</div>,
		document.body,
	);
}

// ---------------------------------------------------------------------------
// The dialog body
// ---------------------------------------------------------------------------

interface SavedCapture {
	key: string;
	entry: Entry | null;
	task: Task | null;
	/** True when the op is still in the outbox (the host was away). */
	queued: boolean;
}

export function CaptureDialogBody({
	chip = null,
	initialText = "",
	now,
	timeZone = WAFFLE_TIME_ZONE,
	projects = [],
	labels = [],
	smartDates: smartDatesProp = true,
	voiceReady: voiceReadyProp,
	onClose = () => {},
	onSaved,
}: {
	/** The preselected chip (`capture` for the `Q` / quick-add path). */
	chip?: EntryKind | null;
	/** Whether a voice note could be transcribed (a Deepgram key). Absent =
	 *  read GET /api/waffle/ml/capabilities on open; false hides the mic. */
	voiceReady?: boolean;
	/** Test seam: the box's starting text (SSR pins the preview this way). */
	initialText?: string;
	/** Test seam: the parser's clock (design: clock is injected). */
	now?: Date;
	timeZone?: string;
	projects?: { id: string; name: string }[];
	labels?: { id: string; name: string }[];
	smartDates?: boolean;
	onClose?: () => void;
	onSaved?: (entry: Entry, task: Task | null) => void;
}) {
	const [text, setText] = useState(initialText);
	const [selected, setSelected] = useState<EntryKind | null>(chip);
	const [smartDates, setSmartDates] = useState(smartDatesProp);
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState<SavedCapture | null>(null);
	const [toast, setToast] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [why, setWhy] = useState("");
	const [whyState, setWhyState] = useState<"idle" | "saving" | "saved" | "error">("idle");
	const [seen, setSeen] = useState<{ title: string; snippet: string }[]>([]);
	const [staged, setStaged] = useState<StagedMedia[]>([]);
	const [recording, setRecording] = useState(false);
	const [recordSeconds, setRecordSeconds] = useState(0);

	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const recordTimer = useRef<ReturnType<typeof setInterval> | null>(null);
	const recorderRef = useRef<VoiceRecorder | null>(null);
	const previewNow = useMemo(() => now ?? new Date(), [now]);
	const preview = useMemo(
		() =>
			capturePreview(text, {
				now: previewNow,
				timeZone,
				projects,
				labels,
				smartDates,
			}),
		[text, previewNow, timeZone, projects, labels, smartDates],
	);

	// Focus once, on open. Re-renders (typing, chip flips, a save) must never
	// steal focus back — the textarea owns it from the first frame.
	useEffect(() => {
		textareaRef.current?.focus();
	}, []);

	// The live capture-defaults read: Settings → Waffle can switch smart date
	// parsing off (segment 16's surface). One read per open; a failure keeps
	// the factory default (on).
	useEffect(() => {
		let cancelled = false;
		fetch("/api/settings")
			.then((response) => (response.ok ? response.json() : null))
			.then((body: { settings?: { waffle?: { smartDates?: unknown } } } | null) => {
				if (!cancelled && body?.settings?.waffle?.smartDates === false) setSmartDates(false);
			})
			.catch(() => {
				/* first boot / offline: the factory default stands */
			});
		return () => {
			cancelled = true;
		};
	}, []);

	// The voice affordance needs a Deepgram key (the transcription gate);
	// one read per open, and no answer keeps the mic — the upload route
	// queues nothing it cannot run, so a wrong guess costs nothing.
	const [voiceReady, setVoiceReady] = useState(voiceReadyProp ?? true);
	useEffect(() => {
		if (voiceReadyProp !== undefined) return;
		let cancelled = false;
		fetch("/api/waffle/ml/capabilities", { cache: "no-store" })
			.then((response) => (response.ok ? response.json() : null))
			.then((body: { transcript?: unknown } | null) => {
				if (!cancelled && typeof body?.transcript === "boolean") setVoiceReady(body.transcript);
			})
			.catch(() => {
				/* the first-frame guess stands */
			});
		return () => {
			cancelled = true;
		};
	}, [voiceReadyProp]);

	// Escape closes (a dialog, not a trap). The document level is where
	// surfaced layers claim it (the ONE-ESC LAW); the textarea's own handler
	// only owns Enter.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (captureKeyAction(event) !== "close") return;
			event.preventDefault();
			event.stopPropagation();
			onClose();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [onClose]);

	useEffect(
		() => () => {
			if (toastTimer.current !== null) clearTimeout(toastTimer.current);
		},
		[],
	);

	const showToast = useCallback(() => {
		setToast(true);
		if (toastTimer.current !== null) clearTimeout(toastTimer.current);
		toastTimer.current = setTimeout(() => {
			toastTimer.current = null;
			setToast(false);
		}, 10_000);
	}, []);

	// A closing dialog must never leave the mic hot or the timer running.
	useEffect(
		() => () => {
			if (recordTimer.current !== null) clearInterval(recordTimer.current);
			recordTimer.current = null;
			const recorder = recorderRef.current;
			recorderRef.current = null;
			if (recorder !== null) {
				for (const track of recorder.stream.getTracks()) track.stop();
				recorder.source.disconnect();
				recorder.worklet.disconnect();
				void recorder.context.close().catch(() => {});
			}
		},
		[],
	);

	const stopRecording = useCallback(async (): Promise<StagedMedia | null> => {
		const recorder = recorderRef.current;
		recorderRef.current = null;
		setRecording(false);
		if (recordTimer.current !== null) {
			clearInterval(recordTimer.current);
			recordTimer.current = null;
		}
		if (recorder === null) return null;
		for (const track of recorder.stream.getTracks()) track.stop();
		recorder.source.disconnect();
		recorder.worklet.disconnect();
		try {
			await recorder.context.close();
		} catch {
			/* already closed by an unmount race */
		}
		const sampleCount = recorder.chunks.reduce((total, chunk) => total + chunk.length, 0);
		if (sampleCount === 0) return null;
		const wav = encodeWavPcm16(recorder.chunks, 16_000);
		return {
			key: newOutboxKey(),
			kind: "audio",
			file: new File([wav], "voice.wav", { type: "audio/wav" }),
			seconds: sampleCount / 16_000,
		};
	}, []);

	/** The mic: 16 kHz mono through the existing `pcm-capture` worklet, then
	 *  WAV in JS. Click to start, click to stop and stage the note. */
	const toggleRecording = useCallback(async () => {
		if (recorderRef.current !== null) {
			const note = await stopRecording();
			if (note !== null) setStaged((current) => [...current, note]);
			return;
		}
		try {
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: {
					channelCount: 1,
					echoCancellation: true,
					noiseSuppression: true,
					autoGainControl: true,
				},
			});
			const context = new AudioContext({ sampleRate: 16_000 });
			await context.audioWorklet.addModule("/worklets/pcm-capture.js");
			if (context.state === "suspended") await context.resume();
			const source = context.createMediaStreamSource(stream);
			const worklet = new AudioWorkletNode(context, "pcm-capture");
			const chunks: Int16Array[] = [];
			worklet.port.onmessage = (event: MessageEvent) => {
				const message = event.data as { type?: string; buffer?: ArrayBuffer };
				if (message.type === "audio" && message.buffer !== undefined) {
					chunks.push(new Int16Array(message.buffer));
				}
			};
			source.connect(worklet);
			// Pull the graph with silence out: an unconnected worklet is never
			// clocked (same rationale as the dictation graph).
			worklet.connect(context.destination);
			recorderRef.current = { context, stream, source, worklet, chunks };
			setRecording(true);
			setRecordSeconds(0);
			recordTimer.current = setInterval(() => setRecordSeconds((value) => value + 1), 1_000);
		} catch {
			setError("The microphone is unavailable.");
		}
	}, [stopRecording]);

	/** Photo picker: downscale + JPEG re-encode before anything is uploaded. */
	const onPickPhotos = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
		const chosen = [...(event.target.files ?? [])];
		event.target.value = "";
		for (const file of chosen) {
			try {
				const prepared = await prepareImageFile(file);
				setStaged((current) => [
					...current,
					{ key: newOutboxKey(), kind: "image", file: prepared },
				]);
			} catch {
				setError("That photo could not be read.");
			}
		}
	}, []);

	const attachStaged = useCallback(
		async (entryId: string) => {
			let failed = false;
			for (const item of staged) {
				try {
					await uploadMediaFile("entry", entryId, item.file, item.key);
				} catch {
					failed = true;
				}
			}
			setStaged([]);
			if (failed) setError("Saved, but an attachment could not be uploaded.");
		},
		[staged],
	);

	const save = useCallback(async () => {
		const raw = text.trim();
		if (raw === "" || saving) return;
		setSaving(true);
		setError(null);
		setSeen([]);
		const key = newOutboxKey();
		const op: OutboxOp = {
			kind: "capture",
			idempotencyKey: key,
			text: raw,
			chip: selected,
			queuedAt: new Date().toISOString(),
		};
		try {
			// Outbox FIRST (design §8.1 step 1) — then try the host.
			try {
				await enqueue(op);
			} catch {
				setError("Could not queue this capture — storage is unavailable.");
				return;
			}
			const result = await drain(sendOutboxOp);
			const sent = takeOutboxResult(key);
			if (sent !== undefined) {
				setSaved({ key, entry: sent.entry, task: sent.task, queued: false });
				setText("");
				showToast();
				void fetchSeenBefore(raw).then((hits) => {
					if (hits.length > 0) setSeen(hits);
				});
				onSaved?.(sent.entry, sent.task);
				// Attachments follow the words (design §8.1: an entry with a
				// pending photo is valid): they need the entry id the save just
				// produced, so the upload starts now, after the save resolved.
				if (staged.length > 0) void attachStaged(sent.entry.id);
				return;
			}
			if (!result.retrying && result.parked > 0) {
				// The server refused this capture (4xx): park happened, hand the
				// words back with the readable reason instead of losing them.
				setText(raw);
				setError(result.error ?? "Could not save this capture.");
				return;
			}
			// The host is away (or an earlier op is blocking the queue): the
			// capture is safe in the outbox and the badge will show it. The
			// outbox carries words, not bytes, so the attachment cannot ride
			// along — say so instead of attaching it to a later capture.
			setSaved({ key, entry: null, task: null, queued: true });
			setText("");
			showToast();
			if (staged.length > 0) {
				setStaged([]);
				setError("Saved to the outbox. The attachment was not kept — the host was away.");
			}
			void fetchSeenBefore(raw).then((hits) => {
				if (hits.length > 0) setSeen(hits);
			});
		} finally {
			setSaving(false);
		}
	}, [text, selected, saving, showToast, onSaved, staged, attachStaged]);

	const undo = useCallback(async () => {
		const current = saved;
		if (current === null) return;
		setSaved(null);
		setToast(false);
		// The badge may have drained the op between the save and the undo —
		// its remembered result is the entry to delete.
		const late = current.entry === null ? takeOutboxResult(current.key) : undefined;
		const target = current.entry ?? late?.entry ?? null;
		if (target !== null) {
			try {
				await fetch(`/api/waffle/entries/${target.id}?soft=0`, { method: "DELETE" });
			} catch {
				/* the host went away again; the next read reflects the truth */
			}
			return;
		}
		await remove(current.key);
	}, [saved]);

	const saveWhy = useCallback(
		async (event: React.FormEvent<HTMLFormElement>) => {
			event.preventDefault();
			const entryId = saved?.entry?.id;
			const answer = why.trim();
			if (entryId === undefined || answer === "") return;
			setWhyState("saving");
			try {
				const response = await fetch(`/api/waffle/entries/${entryId}`, {
					method: "PATCH",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ why: answer }),
				});
				setWhyState(response.ok ? "saved" : "error");
			} catch {
				setWhyState("error");
			}
		},
		[why, saved],
	);

	const onTextKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
		const action = captureKeyAction({
			key: event.key,
			shiftKey: event.shiftKey,
			metaKey: event.metaKey,
			ctrlKey: event.ctrlKey,
			altKey: event.altKey,
			// IME composition Enter belongs to the input method, never to Save.
			isComposing: event.nativeEvent.isComposing,
		});
		if (action === "save") {
			event.preventDefault();
			void save();
		}
		// Escape is the document listener's (it closes from anywhere).
	};

	// Tablet (segment 27.1): a centred sheet at most 640 px wide that never
	// grows past 80% of the VISUAL viewport height — `dvh`, not `vh`, because
	// the on-screen keyboard shrinks the visual viewport and the Save row must
	// stay reachable. The sheet scrolls inside itself; the page behind never
	// does. `lh-safe-bottom` clears the home indicator on the installed app.
	return (
		<div
			role="dialog"
			aria-modal="true"
			aria-label="Capture"
			data-testid="capture-dialog"
			className="settings-dialog-pop lh-safe-bottom flex max-h-[80dvh] w-[640px] max-w-[calc(100vw-2rem)] flex-col overflow-y-auto rounded-md border border-border bg-card shadow-xl"
			onClick={(event) => event.stopPropagation()}
		>
			{/* The one prose box — the capture textarea's affordance is the 1px
			    gold border on focus-within, never an outline (the no-ring law). */}
			<div className="border-b border-border/60 transition-colors focus-within:border-lh-gold-line">
				<textarea
					ref={textareaRef}
					data-testid="capture-textarea"
					/* BIDI (segment 22, L3): a caret and a first line follow what the
					   owner types — an Arabic thought starts on the right — while the
					   dialog's own chrome stays English/LTR. */
					dir="auto"
					className="lh-input max-h-[42dvh] min-h-[104px] w-full resize-none border-0 bg-transparent px-5 py-4 text-foreground placeholder:text-muted-foreground/50"
					rows={3}
					placeholder="Capture anything — a thought, a task, a solution, something you liked…"
					value={text}
					onChange={(event) => setText(event.target.value)}
					onKeyDown={onTextKeyDown}
				/>
			</div>

			<div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
				<TypeChips value={selected} onChange={setSelected} />
				<div className="ml-auto flex items-center gap-1">
					<input
						ref={fileInputRef}
						type="file"
						accept="image/png,image/jpeg,image/webp"
						multiple
						hidden
						data-testid="capture-photo-input"
						onChange={(event) => void onPickPhotos(event)}
					/>
					<button
						type="button"
						data-testid="capture-photo"
						title="Attach a photo"
						aria-label="Attach a photo"
						onClick={() => fileInputRef.current?.click()}
						className="flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:size-11"
					>
						<ImageIcon className="size-3.5" />
					</button>
					{/* No Deepgram key = nothing the note could become (the
					    transcription gate) — the button is not offered. */}
					{voiceReady || recording ? (
						<button
							type="button"
							data-testid="capture-mic"
							data-recording={recording ? "true" : "false"}
							title={recording ? "Stop recording" : "Record voice"}
							aria-label={recording ? "Stop recording" : "Record voice"}
							onClick={() => void toggleRecording()}
							className={cn(
								"flex size-7 items-center justify-center rounded-sm transition-colors hover:bg-accent pointer-coarse:size-11",
								recording ? "text-red-400" : "text-muted-foreground hover:text-foreground",
							)}
						>
							<MicIcon className="size-3.5" />
						</button>
					) : null}
				</div>
			</div>

			{/* Staged attachments ride with the save (they need the entry id
			    the save produces); removing one never touches the words. */}
			{staged.length > 0 || recording ? (
				<div
					data-testid="capture-staged"
					className="flex flex-wrap items-center gap-2 border-b border-border/60 px-5 py-1.5 text-[11px] text-muted-foreground"
				>
					{recording ? (
						<span className="flex items-center gap-1 tabular-nums text-red-400">
							● Recording {formatDuration(recordSeconds)}
						</span>
					) : null}
					{staged.map((item) => (
						<span
							key={item.key}
							data-testid="capture-staged-item"
							data-kind={item.kind}
							className="flex items-center gap-1 rounded-sm border border-border/60 px-1.5 py-0.5"
						>
							{item.kind === "image" ? "Photo" : `Voice ${formatDuration(item.seconds ?? 0)}`}
							<button
								type="button"
								data-testid="capture-staged-remove"
								aria-label="Remove attachment"
								onClick={() =>
									setStaged((current) => current.filter((row) => row.key !== item.key))
								}
								className="text-muted-foreground/60 transition-colors hover:text-red-400 pointer-coarse:flex pointer-coarse:size-11 pointer-coarse:items-center pointer-coarse:justify-center"
							>
								<XIcon className="size-3" />
							</button>
						</span>
					))}
					{staged.length > 0 ? (
						<span className="text-muted-foreground/50">attaches after saving</span>
					) : null}
				</div>
			) : null}

			{/* The parser's preview — mono chrome, quiet; hidden when it has
			    nothing to say (auto-detect, plain note). */}
			{preview.line !== "" ? (
				<div
					data-testid="capture-preview"
					className="border-b border-border/60 px-5 py-2 text-xs text-muted-foreground"
				>
					{preview.line}
				</div>
			) : null}

			{error !== null ? (
				<p
					role="alert"
					data-testid="capture-error"
					className="border-b border-red-500/30 px-5 py-2 text-xs text-red-400"
				>
					{error}
				</p>
			) : null}

			{saved !== null ? (
				<div
					role="status"
					data-testid="capture-saved"
					className="flex flex-wrap items-center gap-2 border-b border-border/60 px-5 py-2 text-xs"
				>
					<span className="text-lh-gold">{saved.queued ? "Queued" : "Saved"}</span>
					{toast ? (
						<>
							<span aria-hidden="true" className="text-muted-foreground/50">
								·
							</span>
							<button
								type="button"
								data-testid="capture-undo"
								onClick={() => void undo()}
								className="text-muted-foreground transition-colors hover:text-foreground"
							>
								Undo
							</button>
						</>
					) : null}
					{saved.queued ? (
						<span className="text-muted-foreground/60">— sends when the host is back</span>
					) : null}
				</div>
			) : null}

			{/* Preferences only, after a save, never blocking: the optional why. */}
			{saved !== null && saved.entry !== null && saved.entry.kind === "preference" ? (
				<form
					onSubmit={(event) => void saveWhy(event)}
					className="flex items-center gap-2 border-b border-border/60 px-5 py-2"
				>
					<input
						data-testid="capture-why"
						dir="auto"
						className="lh-input min-w-0 flex-1 border-0 bg-transparent py-1 text-sm text-foreground placeholder:text-muted-foreground/50"
						placeholder="What did you like about it?"
						value={why}
						onChange={(event) => {
							setWhy(event.target.value);
							if (whyState !== "idle") setWhyState("idle");
						}}
					/>
					{whyState === "saved" ? (
						<span className="text-xs text-muted-foreground/70">Kept</span>
					) : whyState === "error" ? (
						<span className="text-xs text-red-400">Not saved</span>
					) : null}
				</form>
			) : null}

			{/* Seen before: the feature check hides the strip until search ships. */}
			{seen.length > 0 ? (
				<div
					data-testid="capture-seen-before"
					className="flex flex-col gap-1 border-b border-border/60 px-5 py-2"
				>
					<span className="text-xs uppercase tracking-widest text-muted-foreground/60">
						Seen before
					</span>
					{seen.map((hit) => (
						<span key={hit.title} className="truncate font-prose text-sm text-muted-foreground">
							{hit.title}
						</span>
					))}
				</div>
			) : null}

			<div className="flex items-center gap-3 px-5 py-2">
				<span className="text-xs text-muted-foreground/60">
					Enter to save · Shift+Enter for a new line · Esc to close
				</span>
				<button
					type="button"
					data-testid="capture-save"
					onClick={() => void save()}
					disabled={saving || text.trim() === ""}
					className={cn(
						"ml-auto rounded-sm border border-lh-gold-line px-3 py-1 text-xs uppercase tracking-wider text-lh-gold transition-colors hover:bg-lh-gold-soft disabled:pointer-events-none disabled:opacity-40 pointer-coarse:min-h-11 pointer-coarse:px-4",
					)}
				>
					{saving ? "Saving…" : "Save"}
				</button>
			</div>
		</div>
	);
}
