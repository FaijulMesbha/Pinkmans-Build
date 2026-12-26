/**
 * THE DURABLE ML QUEUE (segment 08, plan 08.1) — the SQL half of `jobs.ts`.
 *
 * `ml_jobs` is the durable state: enqueue here, claim ONE row at a time,
 * retry with `attempts`, and requeue an in-flight row after a restart. The
 * runner in `jobs.ts` re-exports `enqueueMlJob` and owns the model calls;
 * this file is split out only so the capture/media stores can enqueue
 * without importing the runner (which imports the stores back).
 *
 * WHY `model_state` HOLDS THE PAYLOAD: the v1 schema (design §7.2) gives
 * `ml_jobs` no payload column, and migrations.ts belongs to segment 02.
 * The optional `payload` the plan's signature carries is therefore stored
 * as a `model_state` row keyed `ml_job_payload:<id>` inside the SAME
 * savepoint as the job row, and deleted when the job reaches a terminal
 * state. See WAVE:DEVIATION id 22 in the segment file.
 *
 * NO EVENT/ACTIVITY ROW here: the queue itself is internal plumbing. The
 * mutations it causes (OCR text, transcript) emit `waffle-changed` and
 * write activity in the media store, where user-visible state changes.
 *
 * CLOUD WAVE (2026-11): the executor is a cloud call, not a local worker.
 * `MlOp` lives here (the queue's own vocabulary); the tick still honours
 * `WAFFLE_ML_NO_AUTOTICK` and stays idle under NODE_ENV=test.
 */

import { newId } from "../../../core/waffle/ids.ts";
import type { OwnerType } from "../../../core/waffle/types.ts";
import { waffleDb } from "../db.ts";

/** The three queue kinds (plan 08.1; `ping` died with the local worker). */
export type MlOp = "embed" | "ocr" | "transcribe";

/** True when the queue should not drive itself: an explicit opt-out (a
 *  future host tick, or a test), or any `NODE_ENV=test` process. */
function isMlAutotickDisabled(): boolean {
	return process.env.WAFFLE_ML_NO_AUTOTICK === "1" || process.env.NODE_ENV === "test";
}

/** How many attempts a job gets before it is marked failed. */
export const ML_JOB_MAX_ATTEMPTS = 3;

/** The payload side-table key prefix (see the module doc). */
const PAYLOAD_KEY = "ml_job_payload:";

/** How often the self-driven host tick drains retries (ms). */
const TICK_MS = 5000;
/** How soon after an enqueue the queue is kicked (ms). */
const KICK_MS = 250;

interface MlTickState {
	interval: NodeJS.Timeout | null;
	kick: NodeJS.Timeout | null;
}

const globalForMlTick = globalThis as typeof globalThis & { __lhWaffleMlTick?: MlTickState };

function tickState(): MlTickState {
	const existing = globalForMlTick.__lhWaffleMlTick;
	if (existing !== undefined) return existing;
	const created: MlTickState = { interval: null, kick: null };
	globalForMlTick.__lhWaffleMlTick = created;
	return created;
}

/**
 * The host drives its own queue (design §10.2: the host sends the work).
 * Enqueueing kicks a run almost immediately (capture-time embedding is
 * allowed to be immediate); a slow timer drains retries and reindex
 * backlogs. Both timers are unref'd and shared process-wide. A future host
 * scheduler can own this by setting `WAFFLE_ML_NO_AUTOTICK=1` and calling
 * `runMlQueueOnce` from its tick.
 */
function ensureAutotick(): void {
	if (isMlAutotickDisabled()) return;
	const tick = tickState();
	const run = (): void => {
		void import("./jobs.ts")
			.then((module) => module.runMlQueueOnce(new Date()))
			.catch((error: unknown) => {
				console.error("[waffle] ml queue tick failed:", error);
			});
	};
	if (tick.interval === null) {
		tick.interval = setInterval(run, TICK_MS);
		tick.interval.unref();
	}
	if (tick.kick === null) {
		tick.kick = setTimeout(() => {
			tick.kick = null;
			run();
		}, KICK_MS);
		tick.kick.unref();
	}
}

export type MlJobState = "queued" | "running" | "done" | "failed";

export interface EnqueueMlJobInput {
	kind: MlOp;
	ownerType: OwnerType;
	ownerId: string;
	/** Opaque, persisted; the runner decides what it means per kind. */
	payload?: unknown;
}

export interface MlJob {
	id: string;
	kind: MlOp;
	ownerType: OwnerType | null;
	ownerId: string | null;
	state: MlJobState;
	attempts: number;
	lastError: string | null;
	payload: unknown;
	createdAt: string;
	updatedAt: string;
}

interface MlJobDbRow {
	id: string;
	kind: string;
	owner_type: string | null;
	owner_id: string | null;
	state: string;
	attempts: number;
	last_error: string | null;
	created_at: string;
	updated_at: string;
}

const JOB_COLUMNS = "id, kind, owner_type, owner_id, state, attempts, last_error, created_at, updated_at";

/** A savepoint that nests inside a caller's transaction (the capture write). */
function atomically<T>(fn: () => T): T {
	const db = waffleDb();
	db.exec("SAVEPOINT waffle_ml_queue");
	try {
		const result = fn();
		db.exec("RELEASE waffle_ml_queue");
		return result;
	} catch (error) {
		try {
			db.exec("ROLLBACK TO waffle_ml_queue");
			db.exec("RELEASE waffle_ml_queue");
		} catch {
			// A failed rollback must not mask the original error.
		}
		throw error;
	}
}

function readPayload(jobId: string): unknown {
	const row = waffleDb()
		.prepare("SELECT value FROM model_state WHERE key = ?")
		.get(`${PAYLOAD_KEY}${jobId}`) as { value: string } | undefined;
	if (row === undefined) return undefined;
	try {
		return JSON.parse(row.value) as unknown;
	} catch {
		return undefined;
	}
}

function writePayload(jobId: string, payload: unknown): void {
	if (payload === undefined) return;
	waffleDb()
		.prepare("INSERT INTO model_state (key, value) VALUES (?, ?)")
		.run(`${PAYLOAD_KEY}${jobId}`, JSON.stringify(payload));
}

function clearPayload(jobId: string): void {
	waffleDb().prepare("DELETE FROM model_state WHERE key = ?").run(`${PAYLOAD_KEY}${jobId}`);
}

function toJob(row: MlJobDbRow): MlJob {
	return {
		id: row.id,
		kind: row.kind as MlOp,
		ownerType: row.owner_type as OwnerType | null,
		ownerId: row.owner_id,
		state: row.state as MlJobState,
		attempts: row.attempts,
		lastError: row.last_error,
		payload: readPayload(row.id),
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

/**
 * Queue one unit of work. The row is the durable state (design §10.0);
 * the optional payload rides in `model_state` (see the module doc).
 */
export function enqueueMlJob(job: EnqueueMlJobInput): string {
	const now = new Date();
	const id = newId(now.getTime());
	const at = now.toISOString();
	atomically(() => {
		waffleDb()
			.prepare(
				"INSERT INTO ml_jobs (id, kind, owner_type, owner_id, state, attempts, last_error, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', 0, NULL, ?, ?)",
			)
			.run(id, job.kind, job.ownerType, job.ownerId, at, at);
		writePayload(id, job.payload);
	});
	ensureAutotick();
	return id;
}

/**
 * Claim the oldest queued job, or null. `attempts` counts the claim, so a
 * crash mid-run still consumes an attempt when the row is requeued.
 */
export function claimNextMlJob(now: Date = new Date()): MlJob | null {
	const db = waffleDb();
	const row = db
		.prepare(
			`SELECT ${JOB_COLUMNS} FROM ml_jobs WHERE state = 'queued' ORDER BY created_at ASC, id ASC LIMIT 1`,
		)
		.get() as MlJobDbRow | undefined;
	if (row === undefined) return null;
	const claimed = db
		.prepare(
			"UPDATE ml_jobs SET state = 'running', attempts = attempts + 1, updated_at = ? WHERE id = ? AND state = 'queued'",
		)
		.run(now.toISOString(), row.id);
	if (claimed.changes === 0) return claimNextMlJob(now);
	return toJob({ ...row, state: "running", attempts: row.attempts + 1, updated_at: now.toISOString() });
}

/** Claim one specific queued row (the runner works a snapshot per run). */
export function claimMlJob(id: string, now: Date = new Date()): MlJob | null {
	const db = waffleDb();
	const row = db.prepare(`SELECT ${JOB_COLUMNS} FROM ml_jobs WHERE id = ?`).get(id) as
		| MlJobDbRow
		| undefined;
	if (row === undefined || row.state !== "queued") return null;
	const claimed = db
		.prepare(
			"UPDATE ml_jobs SET state = 'running', attempts = attempts + 1, updated_at = ? WHERE id = ? AND state = 'queued'",
		)
		.run(now.toISOString(), id);
	if (claimed.changes === 0) return null;
	return toJob({ ...row, state: "running", attempts: row.attempts + 1, updated_at: now.toISOString() });
}

/** Mark a claimed job done and drop its payload. */
export function completeMlJob(id: string, now: Date = new Date()): void {
	atomically(() => {
		waffleDb()
			.prepare("UPDATE ml_jobs SET state = 'done', last_error = NULL, updated_at = ? WHERE id = ?")
			.run(now.toISOString(), id);
		clearPayload(id);
	});
}

/**
 * Record a failure: requeue while attempts remain, otherwise mark failed.
 * Returns what happened so the runner's count stays honest.
 */
export function failMlJob(id: string, error: unknown, now: Date = new Date()): "retry" | "failed" {
	const message = error instanceof Error ? error.message : String(error);
	const row = waffleDb().prepare("SELECT attempts FROM ml_jobs WHERE id = ?").get(id) as
		| { attempts: number }
		| undefined;
	const exhausted = (row?.attempts ?? ML_JOB_MAX_ATTEMPTS) >= ML_JOB_MAX_ATTEMPTS;
	atomically(() => {
		waffleDb()
			.prepare("UPDATE ml_jobs SET state = ?, last_error = ?, updated_at = ? WHERE id = ?")
			.run(exhausted ? "failed" : "queued", message.slice(0, 2000), now.toISOString(), id);
		if (exhausted) clearPayload(id);
	});
	return exhausted ? "failed" : "retry";
}

/**
 * Restart recovery (design §10.0): a row left `running` by a dead process is
 * requeued. Safe because the host is the single job runner (the caller
 * serialises runs and this process is the only one claiming rows).
 */
export function requeueInFlightMlJobs(now: Date = new Date()): number {
	const info = waffleDb()
		.prepare("UPDATE ml_jobs SET state = 'queued', updated_at = ? WHERE state = 'running'")
		.run(now.toISOString());
	return Number(info.changes);
}

/** Ids of every queued job, oldest first (the runner works a snapshot). */
export function queuedMlJobIds(): string[] {
	const rows = waffleDb()
		.prepare("SELECT id FROM ml_jobs WHERE state = 'queued' ORDER BY created_at ASC, id ASC")
		.all() as unknown as { id: string }[];
	return rows.map((row) => row.id);
}

/** One job row by id (tests, diagnostics). */
export function getMlJob(id: string): MlJob | null {
	const row = waffleDb().prepare(`SELECT ${JOB_COLUMNS} FROM ml_jobs WHERE id = ?`).get(id) as
		| MlJobDbRow
		| undefined;
	return row === undefined ? null : toJob(row);
}

/** How many rows are in one state (tests, diagnostics). */
export function countMlJobs(state: MlJobState): number {
	const row = waffleDb().prepare("SELECT COUNT(*) AS n FROM ml_jobs WHERE state = ?").get(state) as {
		n: number;
	};
	return row.n;
}

/** Drop every queued/running job — used before a full reindex by tests. */
export function clearMlJobsForTest(): void {
	waffleDb().exec("DELETE FROM ml_jobs");
	waffleDb().prepare("DELETE FROM model_state WHERE key LIKE ?").run(`${PAYLOAD_KEY}%`);
}
