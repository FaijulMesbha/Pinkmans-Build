/**
 * THE ML JOB RUNNER (segment 08, plan 08.1, design §10.0/§10.2; cloud wave,
 * 2026-11).
 *
 * `ml_jobs` is the durable state; this module claims ONE job at a time and
 * runs it through a CLOUD executor (`cloud-embed.ts`, `cloud-media.ts`) —
 * there is no local worker. The host reads the row, makes the call, and
 * writes the result back through the owning store (`embeddings.ts`,
 * `media.ts`).
 *
 * RETRY: a failure requeues while `attempts < 3`, then marks the job
 * `failed` with the error text. A row left `running` by a crash is
 * requeued at the start of the next run (the row is the durable state).
 * An UNCONFIGURED model is not a failure: the media row goes `unavailable`
 * and the job completes — nothing is retried.
 *
 * CONCURRENCY: runs are serialised process-wide through globalThis (the
 * db.ts discipline — Next route entries fork modules). One job at a time
 * is the design's resource rule; a second `runMlQueueOnce` chains behind
 * the first rather than claiming the same work twice.
 *
 * The queue primitives live in `queue.ts` and are re-exported here so the
 * plan's public surface (`enqueueMlJob`, `runMlQueueOnce`) has one home.
 * The split exists only so the capture/media stores can enqueue without
 * importing this runner (which imports them back).
 */

import { embedOwner } from "../embeddings.ts";
import {
	applyMediaOcrResult,
	applyMediaTranscript,
	applyMediaUnavailable,
	findPendingMedia,
	getMedia,
	mediaFilePath,
	setMediaMlState,
	type MediaRow,
} from "../media.ts";
import { ocrViaCloud, transcribeViaCloud } from "./cloud-media.ts";
import type { MlJob } from "./queue.ts";
import {
	claimMlJob,
	completeMlJob,
	failMlJob,
	queuedMlJobIds,
	requeueInFlightMlJobs,
} from "./queue.ts";

export { enqueueMlJob } from "./queue.ts";
export type { EnqueueMlJobInput, MlJobState, MlOp } from "./queue.ts";

interface MlRunState {
	chain: Promise<void>;
}

const globalForMlRun = globalThis as typeof globalThis & { __lhWaffleMlRun?: MlRunState };

function runState(): MlRunState {
	const existing = globalForMlRun.__lhWaffleMlRun;
	if (existing !== undefined) return existing;
	const created: MlRunState = { chain: Promise.resolve() };
	globalForMlRun.__lhWaffleMlRun = created;
	return created;
}

/**
 * Process every job that was queued when the run started, one at a time.
 * Returns how many jobs were attempted. Serialised against other runs.
 */
export async function runMlQueueOnce(now: Date): Promise<number> {
	const state = runState();
	const run = state.chain.then(
		() => drain(now),
		() => drain(now),
	);
	// The stored chain must never hold a rejected promise (the next run
	// would skip its turn); each caller still sees this run's result.
	state.chain = run.then(
		() => undefined,
		() => undefined,
	);
	return run;
}

async function drain(now: Date): Promise<number> {
	// Restart recovery: nothing else in this process is running a job, so a
	// `running` row is from a dead run (design §10.0).
	requeueInFlightMlJobs(now);
	const ids = queuedMlJobIds();
	let processed = 0;
	for (const id of ids) {
		const job = claimMlJob(id, now);
		if (job === null) continue;
		processed += 1;
		try {
			await runMlJob(job);
			completeMlJob(job.id, now);
		} catch (error) {
			failMlJob(job.id, error, now);
		}
	}
	return processed;
}

/** The media row a job names, or the next unfinished one of its owner. */
function mediaTarget(job: MlJob, kind: "image" | "audio"): MediaRow | null {
	const payload = job.payload;
	if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
		const mediaId = (payload as { mediaId?: unknown }).mediaId;
		if (typeof mediaId === "string" && mediaId !== "") {
			const row = getMedia(mediaId);
			if (row !== null) return row;
		}
	}
	if (job.ownerType === null || job.ownerId === null) return null;
	if (job.ownerType !== "entry" && job.ownerType !== "task") return null;
	return findPendingMedia(job.ownerType, job.ownerId, kind);
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * One job. The cloud executor computes; the host writes through the owning
 * store. A model failure is a real error (the job retries); an unconfigured
 * model degrades to `unavailable` and never reaches the network
 * (design §10.1a).
 */
async function runMlJob(job: MlJob): Promise<void> {
	switch (job.kind) {
		case "embed": {
			if (job.ownerType === null || job.ownerId === null) {
				throw new Error("embed job is missing its owner");
			}
			await embedOwner(job.ownerType, job.ownerId);
			return;
		}
		case "ocr": {
			// A job speaks for the attachment it NAMED; without a payload it
			// falls back to the owner's next unfinished picture (an old row).
			const media = mediaTarget(job, "image");
			if (media === null || media.kind !== "image") return;
			setMediaMlState(media.id, "running");
			let outcome;
			try {
				outcome = await ocrViaCloud(mediaFilePath(media.id), media.mime ?? "image/png");
			} catch (error) {
				applyMediaOcrResult(media.id, { state: "failed", error: errorText(error) });
				throw error;
			}
			if (outcome.state === "unavailable") {
				applyMediaUnavailable(media.id, outcome.reason);
			} else {
				applyMediaOcrResult(media.id, { state: "done", text: outcome.text });
			}
			return;
		}
		case "transcribe": {
			const media = mediaTarget(job, "audio");
			if (media === null || media.kind !== "audio") return;
			setMediaMlState(media.id, "running");
			let outcome;
			try {
				outcome = await transcribeViaCloud(mediaFilePath(media.id));
			} catch (error) {
				// A provider hiccup keeps the row usable; the retry writes the
				// honest state (applyMediaUnavailable on a later pass).
				applyMediaOcrResult(media.id, { state: "failed", error: errorText(error) });
				throw error;
			}
			if (outcome.state === "unavailable") {
				applyMediaUnavailable(media.id, outcome.reason);
			} else {
				applyMediaTranscript(media.id, outcome.text, outcome.durationMs);
			}
			return;
		}
		default:
			throw new Error(`ml job kind ${String(job.kind)} is not implemented yet`);
	}
}
