/**
 * Segment 16 · task 16.1 — the weekly numbers (design §8.4 V9 "This week").
 *
 * The plan's Step 1 list, pinned against a seeded week: completed captures
 * and added tasks are counted inside the local Monday–Sunday window, the
 * overdue trend is the pile's direction since Monday, the per-course line
 * reads the assessment-linked tasks (a course with no open work is absent,
 * never zero), and an empty week is zeros, never nulls. No score, no streak.
 *
 * The resurfacing FEED is pinned here too (it is the server half of 16.2):
 * at most 200 candidates, old entries only, archived rows out, and the
 * toggle in Settings genuinely silences the card.
 *
 * The Waffle settings write seam is exercised here as well: the waffle
 * section is not a registered `PUT /api/settings/[section]`, so the section
 * writes through PATCH /api/waffle/insights/settings (recorded as a wave
 * deviation in the segment file).
 *
 * Hermetic: LH_DATA_DIR before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-insights-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest } = await import("../src/server/waffle/db.ts");
const { createEntry } = await import("../src/server/waffle/entries.ts");
const tasks = await import("../src/server/waffle/tasks.ts");
const academic = await import("../src/server/waffle/academic.ts");
const insights = await import("../src/server/waffle/insights.ts");
const insightsRoute = await import("../app/api/waffle/insights/route.ts");
const resurfaceRoute = await import("../app/api/waffle/insights/resurface/route.ts");
const settingsRoute = await import("../app/api/waffle/insights/settings/route.ts");

const TZ = "Asia/Kuala_Lumpur";
/** Sun 1 Nov 2026, 10:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T02:00:00.000Z");
/** The local Monday of NOW's week: Mon 26 Oct 2026 00:00 KL. */
const WEEK_START_ISO = "2026-10-25T16:00:00.000Z";
const WEEK_END_ISO = "2026-11-01T16:00:00.000Z";
const DAY = 86_400_000;

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
	fs.rmSync(SETTINGS_FILE, { force: true });
}

beforeEach(freshDb);

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function note(text: string, now: Date): void {
	createEntry({ text, chip: "note", idempotencyKey: `note-${text}-${now.toISOString()}`, now });
}

function task(title: string, now: Date, over: { dueAt?: string | null } = {}) {
	return tasks.createTask({ title, now, ...(over.dueAt === undefined ? {} : { dueAt: over.dueAt }) });
}

/** The seeded week every assertion below reads. */
function seedWeek(): { math: { id: string; code: string } } {
	// Three captures inside the week, one outside it.
	note("Solved the parser bug", new Date("2026-10-27T02:00:00.000Z"));
	note("I liked the roast", new Date("2026-10-29T02:00:00.000Z"));
	note("A thought today", new Date("2026-11-01T01:00:00.000Z"));
	note("Last week's thought", new Date("2026-10-20T02:00:00.000Z"));

	// Overdue at Monday 00:00 and still open.
	task("Email the tutor", new Date("2026-10-01T02:00:00.000Z"), { dueAt: "2026-10-20T09:00:00.000Z" });
	task("Read chapter 4", new Date("2026-10-05T02:00:00.000Z"), { dueAt: "2026-10-24T09:00:00.000Z" });
	// Added this week and overdue now (not at Monday 00:00).
	task("Fix the lab report", new Date("2026-10-27T02:00:00.000Z"), { dueAt: "2026-10-29T09:00:00.000Z" });
	// Added this week, nothing overdue about them.
	task("Plan the week", new Date("2026-10-27T03:00:00.000Z"));
	task("Buy milk", new Date("2026-10-28T02:00:00.000Z"), { dueAt: "2026-11-03T09:00:00.000Z" });
	// Completed this week; created long before.
	const finished = task("Old finished work", new Date("2026-10-10T02:00:00.000Z"));
	tasks.completeTask(finished.id, { now: new Date("2026-10-30T02:00:00.000Z") });
	// Completed last week — outside the window.
	const lastWeek = task("Older finished work", new Date("2026-10-11T02:00:00.000Z"));
	tasks.completeTask(lastWeek.id, { now: new Date("2026-10-21T02:00:00.000Z") });

	// Courses: MATH201 has two open assessment-linked tasks, PHYS101's is
	// finished (absent), BIO101 has no work at all (absent).
	const term = academic.createTerm({ name: "Semester 1", now: new Date("2026-10-01T02:00:00.000Z") });
	const courseNow = new Date("2026-10-20T02:00:00.000Z");
	const math = academic.createCourse({ termId: term.id, code: "MATH201", title: "Linear algebra", now: courseNow });
	const phys = academic.createCourse({ termId: term.id, code: "PHYS101", title: "Mechanics", now: courseNow });
	academic.createCourse({ termId: term.id, code: "BIO101", title: "Biology", now: courseNow });
	academic.createAssessment({
		courseId: math.id,
		title: "Problem set 4",
		kind: "assignment",
		dueAt: "2026-11-05T09:00:00.000Z",
		now: courseNow,
	});
	academic.createAssessment({
		courseId: math.id,
		title: "Midterm",
		kind: "exam",
		dueAt: "2026-11-06T09:00:00.000Z",
		now: courseNow,
	});
	const lab = academic.createAssessment({
		courseId: phys.id,
		title: "Lab 2",
		kind: "lab",
		dueAt: "2026-11-08T09:00:00.000Z",
		now: courseNow,
	});
	if (lab.taskId !== null) tasks.completeTask(lab.taskId, { now: new Date("2026-10-21T02:00:00.000Z") });
	return { math: { id: math.id, code: math.code } };
}

describe("weekWindow", () => {
	it("is the local Monday 00:00 → next Monday 00:00 as UTC instants", () => {
		const window = insights.weekWindow(NOW, TZ);
		assert.equal(window.start.toISOString(), WEEK_START_ISO);
		assert.equal(window.end.toISOString(), WEEK_END_ISO);
		assert.equal(window.end.getTime() - window.start.getTime(), 7 * DAY);
	});
});

describe("weekStats", () => {
	it("counts the seeded week: finished, captured, added, overdue trend, per course", () => {
		const { math } = seedWeek();
		const stats = insights.weekStats(NOW, TZ);
		assert.deepEqual(stats, {
			completed: 1,
			captured: 3,
			added: 3,
			// overdue now (3: two from last week + one added this week) minus
			// overdue at Monday 00:00 (2)
			overdueTrend: 1,
			perCourse: [{ courseId: math.id, code: "MATH201", open: 2 }],
		});
	});

	it("has exactly these five fields — no score, no streak, nothing to gamify", () => {
		seedWeek();
		const stats = insights.weekStats(NOW, TZ);
		assert.deepEqual(Object.keys(stats).sort(), [
			"added",
			"captured",
			"completed",
			"overdueTrend",
			"perCourse",
		]);
	});

	it("is deterministic for a given clock", () => {
		seedWeek();
		assert.deepEqual(insights.weekStats(NOW, TZ), insights.weekStats(NOW, TZ));
	});

	it("returns zeros, never nulls, for an empty week", () => {
		const stats = insights.weekStats(NOW, TZ);
		assert.deepEqual(stats, {
			completed: 0,
			captured: 0,
			added: 0,
			overdueTrend: 0,
			perCourse: [],
		});
		for (const value of [stats.completed, stats.captured, stats.added, stats.overdueTrend]) {
			assert.equal(typeof value, "number");
		}
		assert.ok(Array.isArray(stats.perCourse));
	});
});

describe("GET /api/waffle/insights", () => {
	it("answers a WeekStats body and is read-only", async () => {
		seedWeek();
		const response = await insightsRoute.GET();
		assert.equal(response.status, 200);
		const body = (await response.json()) as Record<string, unknown>;
		for (const key of ["completed", "captured", "added", "overdueTrend"]) {
			assert.equal(typeof body[key], "number", key);
		}
		assert.ok(Array.isArray(body.perCourse));
		assert.equal((insightsRoute as Record<string, unknown>).POST, undefined);
		assert.equal((insightsRoute as Record<string, unknown>).PATCH, undefined);
	});
});

describe("resurfaceFeed", () => {
	function oldEntry(text: string, ageDays: number): string {
		return createEntry({
			text,
			chip: "note",
			idempotencyKey: `old-${text}`,
			now: new Date(NOW.getTime() - ageDays * DAY),
		}).entry.id;
	}

	it("hands the client old, unarchived candidates and this week's task titles", () => {
		const old = oldEntry("Solved the integral by substitution", 40);
		const alsoOld = oldEntry("A study playlist that works", 50);
		oldEntry("A brand new thought", 2);
		const thisWeekTask = task("MATH201 problem set", NOW, { dueAt: "2026-11-02T09:00:00.000Z" });
		task("Last week's errand", new Date("2026-10-20T02:00:00.000Z"), {
			dueAt: "2026-10-21T09:00:00.000Z",
		});

		const feed = insights.resurfaceFeed(NOW, TZ);
		assert.equal(feed.enabled, true);
		const ids = feed.candidates.map((row) => row.id);
		assert.deepEqual(ids, [alsoOld, old], "oldest first, the young entry never included");
		assert.ok(feed.thisWeekText.includes(thisWeekTask.title));
		assert.ok(!feed.thisWeekText.includes("Last week's errand"));
	});

	it("caps the candidate pool at 200 (a query, not the whole log)", () => {
		for (let index = 0; index < 205; index += 1) {
			oldEntry(`An old memory number ${index}`, 40 + index);
		}
		const feed = insights.resurfaceFeed(NOW, TZ);
		assert.equal(feed.candidates.length, insights.RESURFACE_CANDIDATE_LIMIT);
		assert.equal(insights.RESURFACE_CANDIDATE_LIMIT, 200);
	});

	it("is silent when the Settings toggle is off", async () => {
		oldEntry("Solved the integral by substitution", 40);
		const patched = await settingsRoute.PATCH(
			new Request("http://localhost/api/waffle/insights/settings", {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ resurfaceCard: false }),
			}),
		);
		assert.equal(patched.status, 200);
		const feed = insights.resurfaceFeed(NOW, TZ);
		assert.deepEqual(feed, { enabled: false, candidates: [], thisWeekText: "" });
	});

	it("is served by GET /api/waffle/insights/resurface", async () => {
		oldEntry("Solved the integral by substitution", 40);
		const response = await resurfaceRoute.GET();
		assert.equal(response.status, 200);
		const body = (await response.json()) as { enabled: boolean; candidates: unknown[] };
		assert.equal(body.enabled, true);
		assert.ok(Array.isArray(body.candidates));
	});
});

describe("waffle settings seam", () => {
	const settingsRequest = (body: unknown): Request =>
		new Request("http://localhost/api/waffle/insights/settings", {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});

	it("GET resolves the factory defaults with no settings record yet", async () => {
		const response = await settingsRoute.GET();
		assert.equal(response.status, 200);
		const body = (await response.json()) as Record<string, unknown>;
		assert.equal(body.smartDates, true);
		assert.equal(body.defaultCaptureKind, "capture");
		assert.equal(body.defaultReminderOffsetMin, 30);
		assert.equal(body.snoozeDefaultMin, 10);
		assert.deepEqual(body.quietHours, { from: "23:00", to: "07:00", p1Exempt: true });
		assert.equal(body.resurfaceCard, true);
	});

	it("PATCH writes exactly the six Waffle-section keys and persists them", async () => {
		const response = await settingsRoute.PATCH(
			settingsRequest({
				smartDates: false,
				defaultCaptureKind: "solution",
				defaultReminderOffsetMin: 0,
				snoozeDefaultMin: 5,
				quietHours: { from: "22:00", to: "06:30", p1Exempt: false },
				resurfaceCard: false,
			}),
		);
		assert.equal(response.status, 200);
		const body = (await response.json()) as Record<string, unknown>;
		assert.equal(body.smartDates, false);
		assert.equal(body.defaultCaptureKind, "solution");
		assert.equal(body.defaultReminderOffsetMin, 0);
		assert.equal(body.snoozeDefaultMin, 5);
		assert.deepEqual(body.quietHours, { from: "22:00", to: "06:30", p1Exempt: false });
		assert.equal(body.resurfaceCard, false);

		// A reload reads the same record; keys this section does not own ride
		// through untouched.
		const stored = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8")) as {
			waffle?: Record<string, unknown>;
		};
		assert.equal(stored.waffle?.defaultCaptureKind, "solution");
		assert.equal(stored.waffle?.resurfaceCard, false);
		const again = (await (await settingsRoute.GET()).json()) as Record<string, unknown>;
		assert.equal(again.snoozeDefaultMin, 5);
	});

	it("rejects a wrong type, an unknown capture kind, a bad clock and an out-of-range number", async () => {
		for (const body of [
			{ smartDates: "yes" },
			{ defaultCaptureKind: "bogus" },
			{ quietHours: { from: "9:00", to: "07:00" } },
			{ quietHours: { from: "23:00", to: "07:00", p1Exempt: "no" } },
			{ snoozeDefaultMin: 0 },
			{ defaultReminderOffsetMin: 2000 },
			{},
		]) {
			const response = await settingsRoute.PATCH(settingsRequest(body));
			assert.equal(response.status, 400, JSON.stringify(body));
		}
		// Nothing was written by the refusals: the defaults still resolve.
		const body = (await (await settingsRoute.GET()).json()) as Record<string, unknown>;
		assert.equal(body.smartDates, true);
		assert.equal(body.snoozeDefaultMin, 10);
	});

	it("rejects a non-object body", async () => {
		const response = await settingsRoute.PATCH(
			new Request("http://localhost/api/waffle/insights/settings", {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: "[]",
			}),
		);
		assert.equal(response.status, 400);
	});

	// Cloud wave: the Providers section's Embeddings block writes through
	// this seam.
	it("PATCH embedding stores the pair, keeps it whole, and {} switches it off", async () => {
		const on = await settingsRoute.PATCH(
			settingsRequest({ embedding: { provider: "openai", model: "text-embedding-3-small" } }),
		);
		assert.equal(on.status, 200);
		assert.deepEqual(((await on.json()) as Record<string, unknown>).embedding, {
			provider: "openai",
			model: "text-embedding-3-small",
		});

		const off = await settingsRoute.PATCH(settingsRequest({ embedding: {} }));
		assert.equal(off.status, 200);
		assert.deepEqual(((await off.json()) as Record<string, unknown>).embedding, {
			provider: null,
			model: null,
		});

		// A provider outside the allowlist / a wrong shape is refused, and the
		// record is untouched (embeddings off after the write above).
		for (const body of [{ embedding: "openai" }, { embedding: { provider: 7, model: "x" } }]) {
			assert.equal((await settingsRoute.PATCH(settingsRequest(body))).status, 400, JSON.stringify(body));
		}
		// An off-allowlist provider is accepted by the parser but dropped by
		// the record's sanitizer — embeddings stay off, never a wrong call.
		const bogus = await settingsRoute.PATCH(
			settingsRequest({ embedding: { provider: "zai", model: "text-embedding-3-small" } }),
		);
		assert.equal(bogus.status, 200);
		assert.deepEqual(((await bogus.json()) as Record<string, unknown>).embedding, {
			provider: null,
			model: null,
		});
	});
});
