/**
 * INSIGHTS — the week's quiet numbers and the weekly resurfacing feed
 * (segment 16, design §8.4 V9 "This week" and §8.3 RESURFACED).
 *
 * One module owns every READ this segment performs over the store, so the
 * route handlers stay thin and no SQL leaks into `app/`. Nothing here
 * writes an activity row or emits `waffle-changed`: insights are a mirror,
 * not a mutation. The ONE write in this file is the Waffle settings section
 * (see the deviation note at the bottom), which goes through the same
 * settings record every other section writes.
 *
 * THE WEEK is the local Monday 00:00 → next Monday 00:00 in the context
 * timezone, converted to UTC instants with `Intl` parts (`localInstant`).
 * Counts come from `task_completions` (finished), `entries` (captured) and
 * `tasks` (added); the overdue trend is the open-overdue pile now minus the
 * pile at Monday 00:00 — positive means it grew. There is no score, no
 * streak and no red: the card only answers "how did the week go".
 *
 * PER COURSE: a task carries no course id, so the only honest link is the
 * academic one (`assessments.task_id`). `perCourse` therefore counts the
 * course's OPEN assessment-linked tasks; a course with none is absent (the
 * brief: "a course with no tasks is absent, not zero").
 *
 * THE FEED is deliberately cheap: at most `RESURFACE_CANDIDATE_LIMIT` (200)
 * old entries, a LIMIT query rather than the whole log, plus the joined
 * titles of this week's tasks for the overlap signal. The pure selector
 * (`src/core/waffle/resurface.ts`) does the ranking on the client.
 */

import {
	WAFFLE_CAPTURE_KINDS,
	resolveWaffle,
	type ResolvedWaffleSettings,
	type UserSettings,
	type WaffleCaptureKind,
	type WaffleEmbeddingSettings,
} from "../../core/settings.ts";
import type { Entry } from "../../core/waffle/types.ts";
import { RESURFACE_MIN_AGE_DAYS, isoWeekdayOf } from "../../core/waffle/resurface.ts";
import { localDayKey, localInstant, shiftDayKey } from "../../core/waffle/view-model.ts";
import { readSettings, writeSettings } from "../../store/settings.ts";
import { waffleDb } from "./db.ts";
import { WaffleValidationError, getEntry } from "./entries.ts";

const DAY_MS = 86_400_000;

/** The week's numbers (brief 16.1 — the shape is a contract). */
export interface WeekStats {
	completed: number;
	captured: number;
	added: number;
	/** The change in open overdue tasks since Monday 00:00 (positive = grew). */
	overdueTrend: number;
	/** Open assessment-linked tasks per course; a course with none is absent. */
	perCourse: { courseId: string; code: string; open: number }[];
}

/** The local week a stats read covers. */
export interface WeekWindow {
	/** Monday 00:00 local, as a UTC instant. */
	start: Date;
	/** The next Monday 00:00 local, as a UTC instant (exclusive). */
	end: Date;
}

function localMidnight(dayKey: string, timeZone: string): Date {
	const iso = localInstant(dayKey, null, timeZone);
	if (iso === null) throw new Error(`insights: not a local day: ${dayKey}`);
	return new Date(iso);
}

/** The Monday–Sunday window containing `now`, in the context timezone. */
export function weekWindow(now: Date, timeZone: string): WeekWindow {
	const today = localDayKey(now, timeZone);
	const monday = shiftDayKey(today, -(isoWeekdayOf(now, timeZone) - 1));
	return {
		start: localMidnight(monday, timeZone),
		end: localMidnight(shiftDayKey(monday, 7), timeZone),
	};
}

function count(sql: string, ...params: (string | number)[]): number {
	const row = waffleDb().prepare(sql).get(...params) as { n: number } | undefined;
	return row?.n ?? 0;
}

/** The week containing `now`: finished, captured, added, overdue direction
 *  and the open course load. Read-only. */
export function weekStats(now: Date, timeZone: string): WeekStats {
	const window = weekWindow(now, timeZone);
	const start = window.start.toISOString();
	const end = window.end.toISOString();
	const at = now.toISOString();

	const completed = count(
		"SELECT COUNT(*) AS n FROM task_completions WHERE completed_at >= ? AND completed_at < ?",
		start,
		end,
	);
	const captured = count(
		"SELECT COUNT(*) AS n FROM entries WHERE created_at >= ? AND created_at < ?",
		start,
		end,
	);
	const added = count(
		"SELECT COUNT(*) AS n FROM tasks WHERE created_at >= ? AND created_at < ?",
		start,
		end,
	);

	// The pile now, and the pile as it stood at Monday 00:00 (due before the
	// week began, not yet finished at that moment — a task finished during
	// the week was already overdue when the week opened).
	const overdueNow = count(
		"SELECT COUNT(*) AS n FROM tasks WHERE archived_at IS NULL AND completed_at IS NULL AND due_at IS NOT NULL AND due_at < ?",
		at,
	);
	const overdueThen = count(
		"SELECT COUNT(*) AS n FROM tasks WHERE archived_at IS NULL AND created_at < ? AND due_at IS NOT NULL AND due_at < ? AND (completed_at IS NULL OR completed_at >= ?)",
		start,
		start,
		start,
	);

	const perCourse = waffleDb()
		.prepare(
			`SELECT c.id AS courseId, c.code AS code, COUNT(t.id) AS open
			 FROM courses c
			 JOIN assessments a ON a.course_id = c.id AND a.task_id IS NOT NULL
			 JOIN tasks t ON t.id = a.task_id
			 WHERE c.archived_at IS NULL AND t.completed_at IS NULL AND t.archived_at IS NULL
			 GROUP BY c.id, c.code
			 HAVING COUNT(t.id) > 0
			 ORDER BY open DESC, c.code ASC, c.id ASC`,
		)
		.all() as unknown as { courseId: string; code: string; open: number }[];

	return {
		completed,
		captured,
		added,
		overdueTrend: overdueNow - overdueThen,
		perCourse: perCourse.map((row) => ({ courseId: row.courseId, code: row.code, open: row.open })),
	};
}

// ---------------------------------------------------------------------------
// The resurfacing feed (the server half of 16.2)
// ---------------------------------------------------------------------------

/** The candidate cap the plan names: a query, never the whole log. */
export const RESURFACE_CANDIDATE_LIMIT = 200;

export interface ResurfaceFeed {
	/** False when Settings → Waffle has the resurfacing card off. */
	enabled: boolean;
	candidates: Entry[];
	/** This week's task titles, joined for the client's token overlap. */
	thisWeekText: string;
}

/** This week's task titles (due inside the week, or added inside it). */
function thisWeekTaskText(window: WeekWindow): string {
	const start = window.start.toISOString();
	const end = window.end.toISOString();
	const rows = waffleDb()
		.prepare(
			`SELECT title FROM tasks
			 WHERE archived_at IS NULL
			   AND ((due_at IS NOT NULL AND due_at >= ? AND due_at < ?)
			        OR (created_at >= ? AND created_at < ?))
			 ORDER BY COALESCE(due_at, created_at) ASC
			 LIMIT 500`,
		)
		.all(start, end, start, end) as unknown as { title: string }[];
	return rows.map((row) => row.title).join(" ");
}

/** The client's candidate pool: entries at least 30 days old, newest last so
 *  the selector's id tie-break is the only ordering it needs. */
export function resurfaceFeed(now: Date, timeZone: string, limit = RESURFACE_CANDIDATE_LIMIT): ResurfaceFeed {
	const settings = resolveWaffle(readSettings());
	if (!settings.resurfaceCard) return { enabled: false, candidates: [], thisWeekText: "" };

	const capped = Math.max(1, Math.min(Math.trunc(limit), RESURFACE_CANDIDATE_LIMIT));
	const cutoff = new Date(now.getTime() - RESURFACE_MIN_AGE_DAYS * DAY_MS).toISOString();
	const rows = waffleDb()
		.prepare(
			`SELECT id FROM entries
			 WHERE archived_at IS NULL AND created_at <= ?
			 ORDER BY created_at ASC, id ASC
			 LIMIT ?`,
		)
		.all(cutoff, capped) as unknown as { id: string }[];
	const candidates: Entry[] = [];
	for (const row of rows) {
		const entry = getEntry(row.id);
		if (entry !== null) candidates.push(entry);
	}
	return { enabled: true, candidates, thisWeekText: thisWeekTaskText(weekWindow(now, timeZone)) };
}

// ---------------------------------------------------------------------------
// The Waffle settings section's write seam
// ---------------------------------------------------------------------------

/** The keys Settings → Waffle edits, plus `embedding` (cloud wave: the
 *  Providers section's Embeddings block writes it through this seam).
 *  Everything else in the `waffle` section (Google, cloud assist) belongs
 *  to other segments and rides through untouched. */
export interface WaffleSettingsPatch {
	smartDates?: boolean;
	defaultCaptureKind?: WaffleCaptureKind;
	defaultReminderOffsetMin?: number;
	snoozeDefaultMin?: number;
	quietHours?: { from?: string; to?: string; p1Exempt?: boolean };
	resurfaceCard?: boolean;
	/** Replace-whole: `{provider, model}`, or `{}` to switch embeddings off. */
	embedding?: WaffleEmbeddingSettings;
}

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

function integer(value: number, field: string, min: number, max: number): number {
	if (!Number.isInteger(value) || value < min || value > max) {
		throw new WaffleValidationError(`${field} must be an integer between ${min} and ${max}`);
	}
	return value;
}

function clock(value: string, field: string): string {
	if (!CLOCK.test(value)) throw new WaffleValidationError(`${field} must be an HH:MM time`);
	return value;
}

function has(body: Record<string, unknown>, key: string): boolean {
	return Object.hasOwn(body, key);
}

/** Type-check one PATCH body into the patch shape. A wrong type is a 400;
 *  ranges and enums are checked by `updateWaffleSettings`. */
export function waffleSettingsPatchFrom(body: Record<string, unknown>): WaffleSettingsPatch {
	const patch: WaffleSettingsPatch = {};
	if (has(body, "smartDates")) {
		if (typeof body.smartDates !== "boolean") throw new WaffleValidationError("smartDates must be a boolean");
		patch.smartDates = body.smartDates;
	}
	if (has(body, "defaultCaptureKind")) {
		const kind = body.defaultCaptureKind;
		if (typeof kind !== "string" || !(WAFFLE_CAPTURE_KINDS as readonly string[]).includes(kind)) {
			throw new WaffleValidationError(
				`defaultCaptureKind must be one of ${WAFFLE_CAPTURE_KINDS.join(", ")}`,
			);
		}
		patch.defaultCaptureKind = kind as WaffleCaptureKind;
	}
	if (has(body, "defaultReminderOffsetMin")) {
		const value = body.defaultReminderOffsetMin;
		if (typeof value !== "number") throw new WaffleValidationError("defaultReminderOffsetMin must be a number");
		patch.defaultReminderOffsetMin = value;
	}
	if (has(body, "snoozeDefaultMin")) {
		const value = body.snoozeDefaultMin;
		if (typeof value !== "number") throw new WaffleValidationError("snoozeDefaultMin must be a number");
		patch.snoozeDefaultMin = value;
	}
	if (has(body, "resurfaceCard")) {
		if (typeof body.resurfaceCard !== "boolean") throw new WaffleValidationError("resurfaceCard must be a boolean");
		patch.resurfaceCard = body.resurfaceCard;
	}
	if (has(body, "quietHours")) {
		const raw = body.quietHours;
		if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
			throw new WaffleValidationError("quietHours must be an object");
		}
		const quiet = raw as Record<string, unknown>;
		const window: { from?: string; to?: string; p1Exempt?: boolean } = {};
		if (has(quiet, "from")) {
			if (typeof quiet.from !== "string") throw new WaffleValidationError("quietHours.from must be a string");
			window.from = quiet.from;
		}
		if (has(quiet, "to")) {
			if (typeof quiet.to !== "string") throw new WaffleValidationError("quietHours.to must be a string");
			window.to = quiet.to;
		}
		if (has(quiet, "p1Exempt")) {
			if (typeof quiet.p1Exempt !== "boolean") {
				throw new WaffleValidationError("quietHours.p1Exempt must be a boolean");
			}
			window.p1Exempt = quiet.p1Exempt;
		}
		if (Object.keys(window).length === 0) {
			throw new WaffleValidationError("quietHours must carry from, to or p1Exempt");
		}
		patch.quietHours = window;
	}
	if (has(body, "embedding")) {
		const raw = body.embedding;
		if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
			throw new WaffleValidationError("embedding must be an object");
		}
		const embedding = raw as Record<string, unknown>;
		const next: WaffleEmbeddingSettings = {};
		const provider = embedding.provider;
		if (provider === undefined || provider === null || provider === "") {
			// The off switch: {} drops the section (sanitizer).
		} else if (typeof provider === "string") {
			next.provider = provider;
		} else {
			throw new WaffleValidationError("embedding.provider must be a string");
		}
		if (typeof embedding.model === "string") next.model = embedding.model;
		patch.embedding = next;
	}
	return patch;
}

/** The resolved Waffle block (delta record + factory defaults). */
export function waffleSettings(): ResolvedWaffleSettings {
	return resolveWaffle(readSettings());
}

/** Merge the edited keys into the ONE settings record. A 400-shaped
 *  `WaffleValidationError` on a bad range/clock; unknown keys are ignored
 *  (the section only ever sends the keys above). */
export function updateWaffleSettings(patch: WaffleSettingsPatch): ResolvedWaffleSettings {
	if (Object.keys(patch).length === 0) throw new WaffleValidationError("no Waffle setting to change");

	const record: UserSettings = readSettings() ?? { version: 1 };
	const waffle = { ...(record.waffle ?? {}) };

	if (patch.smartDates !== undefined) waffle.smartDates = patch.smartDates;
	if (patch.defaultCaptureKind !== undefined) {
		if (!(WAFFLE_CAPTURE_KINDS as readonly string[]).includes(patch.defaultCaptureKind)) {
			throw new WaffleValidationError("defaultCaptureKind is not a capture kind");
		}
		waffle.defaultCaptureKind = patch.defaultCaptureKind;
	}
	if (patch.defaultReminderOffsetMin !== undefined) {
		waffle.defaultReminderOffsetMin = integer(
			patch.defaultReminderOffsetMin,
			"defaultReminderOffsetMin",
			0,
			1440,
		);
	}
	if (patch.snoozeDefaultMin !== undefined) {
		waffle.snoozeDefaultMin = integer(patch.snoozeDefaultMin, "snoozeDefaultMin", 1, 1440);
	}
	if (patch.quietHours !== undefined) {
		const quiet = { ...(waffle.quietHours ?? {}) };
		if (patch.quietHours.from !== undefined) quiet.from = clock(patch.quietHours.from, "quietHours.from");
		if (patch.quietHours.to !== undefined) quiet.to = clock(patch.quietHours.to, "quietHours.to");
		if (patch.quietHours.p1Exempt !== undefined) quiet.p1Exempt = patch.quietHours.p1Exempt;
		waffle.quietHours = quiet;
	}
	if (patch.resurfaceCard !== undefined) waffle.resurfaceCard = patch.resurfaceCard;
	if (patch.embedding !== undefined) {
		// Replace-whole; a provider without its model would be dropped by the
		// sanitizer anyway (the pair is the unit). No provider = off.
		waffle.embedding = patch.embedding.provider === undefined ? undefined : {
			provider: patch.embedding.provider,
			model: patch.embedding.model,
		};
	}

	writeSettings({ ...record, waffle });
	return waffleSettings();
}
