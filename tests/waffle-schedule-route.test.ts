/**
 * Segment 11 · task 11.3 — the schedule, ack and notifications routes.
 *
 * The plan's Step 1 list: `/schedule?from&to&device` returns expanded
 * occurrences with stable ids, sorted and capped; `/ack` applies
 * complete/snooze idempotently; `/notifications?since` returns the calling
 * device's rows only. Every handler is driven directly (Request in, Response
 * out), and the device identity arrives as the remote listener sets it
 * (`x-lh-device-id`) — the "remote door" contract, exercised without a
 * network.
 *
 * Hermetic: LH_DATA_DIR before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-schedule-route-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { subscribe } = await import("../src/core/events.ts");
const tasks = await import("../src/server/waffle/tasks.ts");
const reminders = await import("../src/server/waffle/reminders.ts");
const scheduler = await import("../src/server/waffle/scheduler.ts");
const { MAX_SCHEDULE_OCCURRENCES } = await import("../src/server/waffle/notifications.ts");
const scheduleRoute = await import("../app/api/waffle/schedule/route.ts");
const ackRoute = await import("../app/api/waffle/ack/route.ts");
const notificationsRoute = await import("../app/api/waffle/notifications/route.ts");

/** Sun 1 Nov 2026, 10:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T02:00:00.000Z");
/** 17:00 local on the same day; the 09.4 automatic reminder fires at 16:30. */
const DUE_TODAY = "2026-11-01T09:00:00.000Z";
const AUTO_FIRE = "2026-11-01T08:30:00.000Z";
const BASE = "http://localhost/api/waffle";

interface Occurrence {
	id: string;
	taskId: string;
	reminderId: string;
	fireAt: string;
	title: string;
	body: string | null;
	actions: string[];
}

interface NotificationBody {
	id: string;
	taskId: string | null;
	reminderId: string | null;
	fireAt: string;
	title: string;
	body: string | null;
	ackedAt: string | null;
	action: string | null;
}

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
	fs.rmSync(SETTINGS_FILE, { force: true });
}

beforeEach(freshDb);

after(() => {
	scheduler.stopScheduler();
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function request(
	method: string,
	url: string,
	options: { body?: unknown; headers?: Record<string, string> } = {},
): Request {
	const headers: Record<string, string> = { ...options.headers };
	if (options.body !== undefined) headers["content-type"] = "application/json";
	return new Request(url, {
		method,
		headers,
		...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
	});
}

async function getSchedule(query: string): Promise<Occurrence[]> {
	const response = await scheduleRoute.GET(request("GET", `${BASE}/schedule?${query}`));
	assert.equal(response.status, 200, await response.clone().text());
	return (await response.json()) as Occurrence[];
}

describe("GET /api/waffle/schedule", () => {
	it("returns sorted, stable occurrences with the copy and actions", async () => {
		const task = tasks.createTask({
			title: "Call the dentist",
			dueAt: DUE_TODAY,
			dueHasTime: true,
			now: NOW,
		});
		reminders.createReminder({
			taskId: task.id,
			kind: "absolute",
			triggerAt: "2026-11-01T03:00:00.000Z",
			now: NOW,
		});

		const window = "from=2026-11-01T00:00:00.000Z&to=2026-11-02T00:00:00.000Z";
		const occurrences = await getSchedule(`${window}&device=phone-a`);
		assert.deepEqual(
			occurrences.map((occurrence) => occurrence.fireAt),
			["2026-11-01T03:00:00.000Z", AUTO_FIRE],
			"sorted by fire instant; the 09.4 automatic reminder is included",
		);
		for (const occurrence of occurrences) {
			assert.deepEqual(Object.keys(occurrence).sort(), [
				"actions",
				"body",
				"fireAt",
				"id",
				"reminderId",
				"taskId",
				"title",
			]);
			assert.equal(occurrence.taskId, task.id);
			assert.equal(occurrence.title, "Call the dentist");
			assert.equal(occurrence.body, "Due Nov 1 at 17:00");
			assert.deepEqual(occurrence.actions, ["complete", "snooze"]);
			assert.equal(occurrence.id.length, 32);
		}

		const again = await getSchedule(`${window}&device=phone-a`);
		assert.deepEqual(
			again.map((occurrence) => occurrence.id),
			occurrences.map((occurrence) => occurrence.id),
			"the ids are stable across pulls",
		);
	});

	it("expands a recurring reminder only inside the window", async () => {
		const task = tasks.createTask({ title: "Water", now: NOW });
		reminders.createReminder({
			taskId: task.id,
			kind: "recurring",
			rrule: "FREQ=DAILY",
			rruleDtstart: "2026-11-01T09:00:00.000Z",
			now: NOW,
		});

		const occurrences = await getSchedule(
			"from=2026-11-02T00:00:00.000Z&to=2026-11-04T23:59:59.000Z&device=phone-a",
		);
		assert.deepEqual(
			occurrences.map((occurrence) => occurrence.fireAt),
			[
				"2026-11-02T09:00:00.000Z",
				"2026-11-03T09:00:00.000Z",
				"2026-11-04T09:00:00.000Z",
			],
		);
	});

	it(`caps the payload at ${MAX_SCHEDULE_OCCURRENCES}`, async () => {
		const task = tasks.createTask({ title: "Hourly", priority: 1, now: NOW });
		reminders.createReminder({
			taskId: task.id,
			kind: "recurring",
			rrule: "FREQ=HOURLY",
			rruleDtstart: "2026-11-01T00:00:00.000Z",
			now: NOW,
		});
		const occurrences = await getSchedule(
			"from=2026-11-01T00:00:00.000Z&to=2026-12-31T00:00:00.000Z&device=phone-a",
		);
		assert.equal(occurrences.length, MAX_SCHEDULE_OCCURRENCES);
		const fireAts = occurrences.map((occurrence) => occurrence.fireAt);
		assert.deepEqual(fireAts, [...fireAts].sort());
	});

	it("400s a missing or inverted window", async () => {
		const missing = await scheduleRoute.GET(request("GET", `${BASE}/schedule?to=2026-11-02`));
		assert.equal(missing.status, 400);
		assert.equal(((await missing.json()) as { error: string }).error, "from is required");

		const bad = await scheduleRoute.GET(
			request("GET", `${BASE}/schedule?from=nope&to=2026-11-02T00:00:00.000Z`),
		);
		assert.equal(bad.status, 400);

		const inverted = await scheduleRoute.GET(
			request(
				"GET",
				`${BASE}/schedule?from=2026-11-02T00:00:00.000Z&to=2026-11-01T00:00:00.000Z`,
			),
		);
		assert.equal(inverted.status, 400);
	});
});

describe("POST /api/waffle/ack", () => {
	it("completes from the outbox and replays the same result idempotently", async () => {
		const task = tasks.createTask({ title: "Ack me", now: NOW });
		reminders.createReminder({
			taskId: task.id,
			kind: "absolute",
			triggerAt: NOW.toISOString(),
			now: NOW,
		});
		scheduler.tick(NOW);
		const pulled = (await (
			await notificationsRoute.GET(
				request("GET", `${BASE}/notifications`, { headers: { "x-lh-device-id": "phone-a" } }),
			)
		).json()) as NotificationBody[];
		assert.equal(pulled.length, 1);
		const notificationId = pulled[0]!.id;

		const body = { notificationId, action: "complete" };
		const headers = { "idempotency-key": "ack-route-1", "x-lh-device-id": "phone-a" };
		const first = await ackRoute.POST(request("POST", `${BASE}/ack`, { body, headers }));
		assert.equal(first.status, 200);
		const firstBody = (await first.json()) as NotificationBody;
		assert.equal(firstBody.action, "complete");
		// The route runs on the real clock (tests have no clock injection seam
		// over HTTP); the pinned fake clock only creates the rows.
		assert.notEqual(tasks.getTask(task.id)?.completedAt, null);

		const replay = await ackRoute.POST(request("POST", `${BASE}/ack`, { body, headers }));
		assert.equal(replay.status, 200);
		assert.deepEqual(await replay.json(), firstBody);
		const completions = waffleDb()
			.prepare("SELECT COUNT(*) AS n FROM task_completions WHERE task_id = ?")
			.get(task.id) as { n: number };
		assert.equal(completions.n, 1, "the replay did not complete the task twice");
	});

	it("snoozes and the schedule shows the snoozed instant", async () => {
		const task = tasks.createTask({ title: "Snooze me", now: NOW });
		const reminder = reminders.createReminder({
			taskId: task.id,
			kind: "absolute",
			triggerAt: NOW.toISOString(),
			now: NOW,
		});
		scheduler.tick(NOW);
		const [pulled] = (await (
			await notificationsRoute.GET(request("GET", `${BASE}/notifications`))
		).json()) as NotificationBody[];

		const until = "2026-11-01T02:10:00.000Z";
		const response = await ackRoute.POST(
			request("POST", `${BASE}/ack`, {
				body: { notificationId: pulled!.id, action: "snooze", at: until },
				headers: { "x-lh-device-id": "phone-a" },
			}),
		);
		assert.equal(response.status, 200);
		assert.equal(reminders.getReminder(reminder.id)?.nextFireAt, until);

		const occurrences = await getSchedule(
			"from=2026-11-01T02:00:00.000Z&to=2026-11-01T03:00:00.000Z&device=phone-a",
		);
		assert.deepEqual(
			occurrences.map((occurrence) => occurrence.fireAt),
			[until],
			"the phone's next schedule is the snooze instant",
		);
	});

	it("400s a missing notificationId, a bad action and an unknown notification", async () => {
		const missing = await ackRoute.POST(
			request("POST", `${BASE}/ack`, { body: { action: "dismiss" } }),
		);
		assert.equal(missing.status, 400);

		const badAction = await ackRoute.POST(
			request("POST", `${BASE}/ack`, {
				body: { notificationId: "n1", action: "explode" },
			}),
		);
		assert.equal(badAction.status, 400);

		const unknown = await ackRoute.POST(
			request("POST", `${BASE}/ack`, {
				body: { notificationId: "nope", action: "dismiss" },
			}),
		);
		assert.equal(unknown.status, 404);
	});
});

describe("GET /api/waffle/notifications", () => {
	it("returns the listener device's rows, honours the cursor and excludes acked rows", async () => {
		const one = tasks.createTask({ title: "One", now: NOW });
		const two = tasks.createTask({ title: "Two", now: NOW });
		reminders.createReminder({
			taskId: one.id,
			kind: "absolute",
			triggerAt: "2026-11-01T03:00:00.000Z",
			now: NOW,
		});
		reminders.createReminder({
			taskId: two.id,
			kind: "absolute",
			triggerAt: "2026-11-01T04:00:00.000Z",
			now: NOW,
		});
		scheduler.tick(new Date("2026-11-01T04:00:00.000Z"));

		const all = (await (
			await notificationsRoute.GET(
				request("GET", `${BASE}/notifications`, { headers: { "x-lh-device-id": "phone-a" } }),
			)
		).json()) as NotificationBody[];
		assert.deepEqual(
			all.map((row) => row.title),
			["One", "Two"],
		);

		const tail = (await (
			await notificationsRoute.GET(
				request("GET", `${BASE}/notifications?since=2026-11-01T03:00:00.000Z`, {
					headers: { "x-lh-device-id": "phone-a" },
				}),
			)
		).json()) as NotificationBody[];
		assert.deepEqual(
			tail.map((row) => row.title),
			["Two"],
		);

		waffleDb()
			.prepare(
				`INSERT INTO notifications (id, device_id, task_id, reminder_id, title, body, fire_at, delivered_at, acked_at, action)
				 VALUES ('other', 'phone-b', NULL, NULL, 'Other', NULL, '2026-11-01T04:30:00.000Z', NULL, NULL, NULL)`,
			)
			.run();
		const scoped = (await (
			await notificationsRoute.GET(
				request("GET", `${BASE}/notifications`, { headers: { "x-lh-device-id": "phone-a" } }),
			)
		).json()) as NotificationBody[];
		assert.equal(scoped.length, 2, "phone-b's row is invisible to phone-a");

		await ackRoute.POST(
			request("POST", `${BASE}/ack`, {
				body: { notificationId: all[0]!.id, action: "dismiss" },
				headers: { "x-lh-device-id": "phone-a" },
			}),
		);
		const afterAck = (await (
			await notificationsRoute.GET(
				request("GET", `${BASE}/notifications`, { headers: { "x-lh-device-id": "phone-a" } }),
			)
		).json()) as NotificationBody[];
		assert.deepEqual(
			afterAck.map((row) => row.title),
			["Two"],
		);
	});

	it("400s a bad cursor", async () => {
		const response = await notificationsRoute.GET(
			request("GET", `${BASE}/notifications?since=yesterday`),
		);
		assert.equal(response.status, 400);
	});
});

describe("remote door plumbing", () => {
	it("the routes are plain Request handlers and the device header wins over ?device", async () => {
		const first = tasks.createTask({ title: "H", now: NOW });
		reminders.createReminder({
			taskId: first.id,
			kind: "absolute",
			triggerAt: NOW.toISOString(),
			now: NOW,
		});
		scheduler.tick(NOW);
		waffleDb()
			.prepare(
				`INSERT INTO notifications (id, device_id, task_id, reminder_id, title, body, fire_at, delivered_at, acked_at, action)
				 VALUES ('addressed', 'phone-b', NULL, NULL, 'B only', NULL, '2026-11-01T05:00:00.000Z', NULL, NULL, NULL)`,
			)
			.run();
		const response = await notificationsRoute.GET(
			request("GET", `${BASE}/notifications?device=phone-b`, {
				headers: { "x-lh-device-id": "phone-a" },
			}),
		);
		const rows = (await response.json()) as NotificationBody[];
		assert.deepEqual(
			rows.map((row) => row.title),
			["H"],
			"the listener's authenticated header scopes the pull",
		);
	});
});

describe("events", () => {
	it("a complete ack emits waffle-changed for the refetch", async () => {
		const task = tasks.createTask({ title: "Event", now: NOW });
		reminders.createReminder({
			taskId: task.id,
			kind: "absolute",
			triggerAt: NOW.toISOString(),
			now: NOW,
		});
		scheduler.tick(NOW);
		const [pulled] = (await (
			await notificationsRoute.GET(request("GET", `${BASE}/notifications`))
		).json()) as NotificationBody[];

		const events: string[] = [];
		const off = subscribe((event) => events.push(event.type));
		await ackRoute.POST(
			request("POST", `${BASE}/ack`, {
				body: { notificationId: pulled!.id, action: "complete" },
			}),
		);
		off();
		assert.ok(events.includes("waffle-changed"));
		assert.equal(events.length >= 1, true);
	});
});
