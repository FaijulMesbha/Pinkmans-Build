/**
 * Segment 09 · task 09.5 — the task-engine routes.
 *
 * The handlers are driven directly (Request in, Response out) exactly as the
 * segment-05 route tests do; the data dir is a temp directory set before the
 * first import.
 *
 * Acceptance pinned here (brief 09.5): the whole lifecycle is drivable over
 * HTTP — create project → section → task with recurrence → complete → the
 * next occurrence appears → reminder rows exist → bulk reschedule — every
 * POST is idempotent on `Idempotency-Key`, every validation failure is 400
 * with a message, an unknown id is 404, and one `waffle-changed` fires per
 * successful mutation (never for a replay or a refusal).
 *
 * Hermetic: LH_DATA_DIR before the first import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-task-routes-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { resetWaffleDbForTest, waffleDb } = await import("../src/server/waffle/db.ts");
const { subscribe } = await import("../src/core/events.ts");

const tasksRoute = await import("../app/api/waffle/tasks/route.ts");
const taskRoute = await import("../app/api/waffle/tasks/[id]/route.ts");
const completeRoute = await import("../app/api/waffle/tasks/[id]/complete/route.ts");
const snoozeRoute = await import("../app/api/waffle/tasks/[id]/snooze/route.ts");
const moveRoute = await import("../app/api/waffle/tasks/[id]/move/route.ts");
const bulkRoute = await import("../app/api/waffle/tasks/bulk/route.ts");
const projectsRoute = await import("../app/api/waffle/projects/route.ts");
const projectRoute = await import("../app/api/waffle/projects/[id]/route.ts");
const sectionsRoute = await import("../app/api/waffle/sections/route.ts");
const sectionRoute = await import("../app/api/waffle/sections/[id]/route.ts");
const labelsRoute = await import("../app/api/waffle/labels/route.ts");
const viewsRoute = await import("../app/api/waffle/views/route.ts");
const viewRoute = await import("../app/api/waffle/views/[id]/route.ts");
const remindersRoute = await import("../app/api/waffle/reminders/route.ts");
const reminderRoute = await import("../app/api/waffle/reminders/[id]/route.ts");

/** A fixed future due date; the recurrence assertions below must not drift with
 *  the wall clock (a Nov-2026 date made the "next occurrence" a no-op once the
 *  real clock passed it). Tue 1 Jan 2030, 10:00 in Asia/Kuala_Lumpur. */
const DUE_TODAY = "2030-01-01T09:00:00.000Z";
/** A due date already past, so completing the daily series advances past the
 *  wall clock. The exact next occurrence depends on "now", so the assertions
 *  below derive it from the response instead of hardcoding a calendar day. */
const PAST_DUE = "2020-01-01T09:00:00.000Z";
const BASE = "http://localhost/api/waffle";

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

function withId(id: string): { params: Promise<{ id: string }> } {
	return { params: Promise.resolve({ id }) };
}

type RouteHandler = (
	req: Request,
	context: { params: Promise<{ id: string }> },
) => Promise<Response>;

let keyCounter = 0;

/** Drive one POST; the `:id` context is read back out of the URL. */
function post(
	handler: RouteHandler,
	url: string,
	body: unknown = {},
	key = `auto-${keyCounter++}`,
): Promise<Response> {
	const id = /\/(?:tasks|projects|views|reminders)\/([^/]+)/.exec(new URL(url).pathname)?.[1] ?? "";
	return handler(
		request("POST", url, {
			body,
			headers: { "idempotency-key": key, "x-lh-device-id": "device-routes" },
		}),
		{ params: Promise.resolve({ id }) },
	);
}

function listen(): { events: ServerEvent[]; off: () => void } {
	const events: ServerEvent[] = [];
	const off = subscribe((event) => events.push(event));
	return { events, off };
}

function count(
	table: "tasks" | "task_completions" | "projects" | "sections" | "tags" | "saved_views" | "reminders" | "activity",
): number {
	const row = waffleDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
	return row.n;
}

interface TaskBody {
	id: string;
	title: string;
	dueAt: string | null;
	completedAt: string | null;
	completedCount: number;
	projectId: string | null;
	sectionId: string | null;
	orderKey: string;
	reminders: { id: string; kind: string; nextFireAt: string | null }[];
}

describe("the lifecycle over HTTP", () => {
	it("project → section → recurring task → complete → bulk reschedule", async () => {
		const projectResponse = await post(projectsRoute.POST, `${BASE}/projects`, { name: "Studies" });
		assert.equal(projectResponse.status, 200);
		const project = (await projectResponse.json()) as { id: string };

		const sectionResponse = await post(sectionsRoute.POST, `${BASE}/sections`, {
			projectId: project.id,
			name: "To do",
		});
		assert.equal(sectionResponse.status, 200);
		const section = (await sectionResponse.json()) as { id: string };

		const labelResponse = await post(labelsRoute.POST, `${BASE}/labels`, { name: "Reading" });
		assert.equal(labelResponse.status, 200);
		const label = (await labelResponse.json()) as { id: string };

		const taskResponse = await post(tasksRoute.POST, `${BASE}/tasks`, {
			title: "Read the chapter",
			projectId: project.id,
			sectionId: section.id,
			labelIds: [label.id],
			dueAt: PAST_DUE,
			dueHasTime: true,
			recurrenceRule: "FREQ=DAILY",
		});
		assert.equal(taskResponse.status, 200);
		const task = (await taskResponse.json()) as TaskBody;
		assert.equal(task.projectId, project.id);
		assert.equal(task.sectionId, section.id);
		assert.equal(task.reminders.length, 1, "the automatic reminder exists as a real row");
		assert.equal(task.dueAt, PAST_DUE);

		const completeResponse = await post(
			completeRoute.POST,
			`${BASE}/tasks/${task.id}/complete`,
			{},
			"complete-1",
		);
		assert.equal(completeResponse.status, 200);
		const advanced = (await completeResponse.json()) as TaskBody;
		const nextDue = advanced.dueAt;
		assert.ok(nextDue !== null && nextDue > PAST_DUE, "the next occurrence appeared");
		assert.equal(advanced.completedAt, null);
		assert.equal(advanced.completedCount, 1);

		const listResponse = await tasksRoute.GET(request("GET", `${BASE}/tasks?projectId=${project.id}`));
		const listed = (await listResponse.json()) as { tasks: TaskBody[] };
		assert.deepEqual(
			listed.tasks.map((row) => row.id),
			[task.id],
		);

		const remindersResponse = await remindersRoute.GET(
			request("GET", `${BASE}/reminders?task=${task.id}`),
		);
		const reminderRows = (await remindersResponse.json()) as { id: string; nextFireAt: string | null }[];
		assert.equal(reminderRows.length, 1);
		const expectedNextFire = new Date(new Date(nextDue).getTime() - 30 * 60_000).toISOString();
		assert.equal(reminderRows[0]?.nextFireAt, expectedNextFire, "re-armed for the new occurrence");

		const bulkResponse = await post(
			bulkRoute.POST,
			`${BASE}/tasks/bulk`,
			{ ids: [task.id], patch: { dueAt: "2030-01-05T09:00:00.000Z", dueHasTime: true } },
			"bulk-1",
		);
		assert.equal(bulkResponse.status, 200);
		assert.deepEqual(await bulkResponse.json(), { applied: 1 });

		const reread = (await (await taskRoute.GET(request("GET", `${BASE}/tasks/${task.id}`), withId(task.id))).json()) as TaskBody;
		assert.equal(reread.dueAt, "2030-01-05T09:00:00.000Z");
		assert.equal(reread.reminders[0]?.nextFireAt, "2030-01-05T08:30:00.000Z", "the cache followed the due time");
	});

	it("drives move, snooze, patch and delete", async () => {
		const project = (await (
			await post(projectsRoute.POST, `${BASE}/projects`, { name: "Board" }, "p-board")
		).json()) as { id: string };
		const first = (await (
			await post(
				tasksRoute.POST,
				`${BASE}/tasks`,
				{ title: "First", projectId: project.id, dueAt: DUE_TODAY, dueHasTime: true },
				"t-first",
			)
		).json()) as TaskBody;
		const second = (await (
			await post(tasksRoute.POST, `${BASE}/tasks`, { title: "Second", projectId: project.id }, "t-second")
		).json()) as TaskBody;

		const moved = await post(
			moveRoute.POST,
			`${BASE}/tasks/${second.id}/move`,
			{ beforeId: first.id },
			"move-1",
		);
		assert.equal(moved.status, 200);
		assert.ok(((await moved.json()) as TaskBody).orderKey < first.orderKey);

		const snoozed = await post(snoozeRoute.POST, `${BASE}/tasks/${first.id}/snooze`, { minutes: 10 }, "snooze-1");
		assert.equal(snoozed.status, 200);
		const snoozeBody = (await snoozed.json()) as { snoozed: number; until: string };
		assert.equal(snoozeBody.snoozed, 1);
		const deltaMin = (Date.parse(snoozeBody.until) - Date.now()) / 60_000;
		assert.ok(deltaMin > 9 && deltaMin <= 11, "the snooze is ten minutes from now");

		const patched = await taskRoute.PATCH(
			request("PATCH", `${BASE}/tasks/${first.id}`, { body: { title: "Renamed", priority: 1 } }),
			withId(first.id),
		);
		assert.equal(patched.status, 200);
		const patchedBody = (await patched.json()) as TaskBody;
		assert.equal(patchedBody.title, "Renamed");
		assert.equal((patchedBody as unknown as { priority: number }).priority, 1);

		const deleted = await taskRoute.DELETE(request("DELETE", `${BASE}/tasks/${second.id}`), withId(second.id));
		assert.equal(deleted.status, 200);
		assert.deepEqual(await deleted.json(), { ok: true, hard: false });

		const refused = await projectRoute.DELETE(
			request("DELETE", `${BASE}/projects/${project.id}`),
			withId(project.id),
		);
		assert.equal(refused.status, 400, "a project holding a task refuses a plain delete");

		const cascaded = await projectRoute.DELETE(
			request("DELETE", `${BASE}/projects/${project.id}?cascade=1`),
			withId(project.id),
		);
		assert.equal(cascaded.status, 200);
		assert.equal(count("tasks"), 2, "cascade archives, never hard-deletes");
	});

	it("renames and removes a section without touching its tasks", async () => {
		const project = (await (
			await post(projectsRoute.POST, `${BASE}/projects`, { name: "Columns" }, "p-cols")
		).json()) as { id: string };
		const section = (await (
			await post(sectionsRoute.POST, `${BASE}/sections`, { projectId: project.id, name: "Todo" }, "s-cols")
		).json()) as { id: string };
		const task = (await (
			await post(tasksRoute.POST, `${BASE}/tasks`, { title: "Stays", sectionId: section.id }, "t-cols")
		).json()) as TaskBody;

		const patched = await sectionRoute.PATCH(
			request("PATCH", `${BASE}/sections/${section.id}`, { body: { name: "Doing" } }),
			withId(section.id),
		);
		assert.equal(patched.status, 200);
		assert.equal(((await patched.json()) as { name: string }).name, "Doing");

		const deleted = await sectionRoute.DELETE(
			request("DELETE", `${BASE}/sections/${section.id}`),
			withId(section.id),
		);
		assert.equal(deleted.status, 200);
		assert.equal(count("sections"), 0);
		assert.equal(count("tasks"), 1, "the task loses its column, not its project");
		assert.equal(
			(await sectionRoute.GET(request("GET", `${BASE}/sections/x`), withId("x"))).status,
			404,
		);

		const reread = (await (
			await taskRoute.GET(request("GET", `${BASE}/tasks/${task.id}`), withId(task.id))
		).json()) as TaskBody;
		assert.equal(reread.projectId, project.id);
		assert.equal(reread.sectionId, null);
	});

	it("round-trips a saved view", async () => {
		const created = await post(viewsRoute.POST, `${BASE}/views`, {
			name: "Essays",
			surface: "tasks",
			config: { filters: { text: "essay" } },
			pinned: true,
		});
		assert.equal(created.status, 200);
		const view = (await created.json()) as { id: string; config: Record<string, unknown> };
		assert.deepEqual(view.config, { filters: { text: "essay" } });

		const patched = await viewRoute.PATCH(
			request("PATCH", `${BASE}/views/${view.id}`, { body: { pinned: false } }),
			withId(view.id),
		);
		assert.equal(patched.status, 200);
		assert.equal(((await patched.json()) as { pinned: boolean }).pinned, false);

		const deleted = await viewRoute.DELETE(request("DELETE", `${BASE}/views/${view.id}`), withId(view.id));
		assert.equal(deleted.status, 200);
		assert.equal(count("saved_views"), 0);
	});

	it("creates a reminder of every kind through the collection route", async () => {
		const task = (await (
			await post(tasksRoute.POST, `${BASE}/tasks`, { title: "Ring" }, "t-ring")
		).json()) as TaskBody;

		const absolute = await post(remindersRoute.POST, `${BASE}/reminders`, {
			taskId: task.id,
			kind: "absolute",
			triggerAt: DUE_TODAY,
		});
		assert.equal(absolute.status, 200);
		const relative = await post(remindersRoute.POST, `${BASE}/reminders`, {
			taskId: task.id,
			kind: "relative",
			offsetMin: 30,
		});
		assert.equal(relative.status, 200);
		const location = await post(remindersRoute.POST, `${BASE}/reminders`, {
			taskId: task.id,
			kind: "location",
			latitude: 3.139,
			longitude: 101.6869,
		});
		assert.equal(location.status, 200);
		assert.equal(count("reminders"), 3);

		const listed = (await (
			await remindersRoute.GET(request("GET", `${BASE}/reminders?task=${task.id}`))
		).json()) as unknown[];
		assert.equal(listed.length, 3);
	});
});

describe("validation and not-found", () => {
	it("requires Idempotency-Key on every POST", async () => {
		const url = `${BASE}/whatever`;
		const calls: (() => Promise<Response>)[] = [
			() => tasksRoute.POST(request("POST", url, { body: {} })),
			() => completeRoute.POST(request("POST", url, { body: {} }), withId("x")),
			() => snoozeRoute.POST(request("POST", url, { body: {} }), withId("x")),
			() => moveRoute.POST(request("POST", url, { body: {} }), withId("x")),
			() => bulkRoute.POST(request("POST", url, { body: {} })),
			() => projectsRoute.POST(request("POST", url, { body: {} })),
			() => sectionsRoute.POST(request("POST", url, { body: {} })),
			() => labelsRoute.POST(request("POST", url, { body: {} })),
			() => viewsRoute.POST(request("POST", url, { body: {} })),
			() => remindersRoute.POST(request("POST", url, { body: {} })),
		];
		for (const call of calls) {
			const response = await call();
			assert.equal(response.status, 400, "a POST without the key is a 400");
		}
	});

	it("rejects malformed task bodies", async () => {
		assert.equal((await post(tasksRoute.POST, `${BASE}/tasks`, { title: "   " }, "v1")).status, 400);
		assert.equal((await post(tasksRoute.POST, `${BASE}/tasks`, {}, "v2")).status, 400);
		assert.equal(
			(await post(tasksRoute.POST, `${BASE}/tasks`, { title: "x", dueHasTime: "yes" }, "v3")).status,
			400,
		);
	});

	it("rejects malformed query strings", async () => {
		assert.equal((await tasksRoute.GET(request("GET", `${BASE}/tasks?view=someday`))).status, 400);
		assert.equal((await tasksRoute.GET(request("GET", `${BASE}/tasks?limit=0`))).status, 400);
		assert.equal((await tasksRoute.GET(request("GET", `${BASE}/tasks?completed=maybe`))).status, 400);
	});

	it("404s on an unknown id for every resource", async () => {
		assert.equal((await taskRoute.GET(request("GET", `${BASE}/tasks/x`), withId("x"))).status, 404);
		assert.equal(
			(await taskRoute.PATCH(request("PATCH", `${BASE}/tasks/x`, { body: { title: "y" } }), withId("x")))
				.status,
			404,
		);
		assert.equal((await taskRoute.DELETE(request("DELETE", `${BASE}/tasks/x`), withId("x"))).status, 404);
		assert.equal((await projectRoute.GET(request("GET", `${BASE}/projects/x`), withId("x"))).status, 404);
		assert.equal((await viewRoute.GET(request("GET", `${BASE}/views/x`), withId("x"))).status, 404);
		assert.equal((await reminderRoute.GET(request("GET", `${BASE}/reminders/x`), withId("x"))).status, 404);
		assert.equal(
			(
				await post(completeRoute.POST, `${BASE}/tasks/x/complete`, {}, "c-missing")
			).status,
			404,
		);
		assert.equal(
			(await post(snoozeRoute.POST, `${BASE}/tasks/x/snooze`, { minutes: 5 }, "s-missing")).status,
			404,
		);
		assert.equal(
			(await post(moveRoute.POST, `${BASE}/tasks/x/move`, { beforeId: null }, "m-missing")).status,
			404,
		);
	});

	it("rejects malformed bodies on the specialised routes", async () => {
		const task = (await (
			await post(tasksRoute.POST, `${BASE}/tasks`, { title: "Bodies" }, "t-bodies")
		).json()) as TaskBody;

		assert.equal(
			(await post(completeRoute.POST, `${BASE}/tasks/${task.id}/complete`, { completed: "yes" }, "c-bad"))
				.status,
			400,
		);
		assert.equal(
			(await post(snoozeRoute.POST, `${BASE}/tasks/${task.id}/snooze`, { minutes: "ten" }, "s-bad")).status,
			400,
		);
		assert.equal(
			(await post(moveRoute.POST, `${BASE}/tasks/${task.id}/move`, { beforeId: 4 }, "m-bad")).status,
			400,
		);
		assert.equal((await post(bulkRoute.POST, `${BASE}/tasks/bulk`, { ids: [] }, "b-bad")).status, 400);
		assert.equal(
			(await post(bulkRoute.POST, `${BASE}/tasks/bulk`, { ids: ["a"] }, "b-bad2")).status,
			400,
		);
		assert.equal(
			(await post(remindersRoute.POST, `${BASE}/reminders`, { taskId: task.id, kind: "relative" }, "r-bad"))
				.status,
			400,
		);
	});

	it("rejects malformed project, label, view and reminder bodies", async () => {
		assert.equal((await post(projectsRoute.POST, `${BASE}/projects`, { name: 7 }, "p-bad")).status, 400);
		assert.equal(
			(await post(projectsRoute.POST, `${BASE}/projects`, { name: "x", kind: "folder" }, "p-bad2")).status,
			400,
		);
		assert.equal((await post(labelsRoute.POST, `${BASE}/labels`, { name: "" }, "l-bad")).status, 400);
		assert.equal(
			(await post(viewsRoute.POST, `${BASE}/views`, { name: "x", surface: "graph" }, "v-bad")).status,
			400,
		);
		assert.equal(
			(await post(viewsRoute.POST, `${BASE}/views`, { name: "x", surface: "tasks", config: 4 }, "v-bad2"))
				.status,
			400,
		);
		assert.equal(
			(await post(remindersRoute.POST, `${BASE}/reminders`, { kind: "absolute", triggerAt: DUE_TODAY }, "r-bad2"))
				.status,
			400,
		);
		assert.equal(
			(
				await post(remindersRoute.POST, `${BASE}/reminders`, { taskId: "missing", kind: "absolute", triggerAt: DUE_TODAY }, "r-bad3")
			).status,
			404,
		);

		const label = (await (
			await post(labelsRoute.POST, `${BASE}/labels`, { name: "Unique" }, "l-one")
		).json()) as { id: string };
		assert.notEqual(label.id, "");
		const duplicate = await post(labelsRoute.POST, `${BASE}/labels`, { name: "unique" }, "l-two");
		assert.equal(duplicate.status, 400, "labels are unique by lowercase name");

		assert.equal(
			(await post(sectionsRoute.POST, `${BASE}/sections`, { projectId: "missing", name: "S" }, "sec-bad"))
				.status,
			404,
		);
	});
});

describe("idempotency on POST", () => {
	it("replays the first result and writes nothing twice", async () => {
		const project = (await (
			await post(projectsRoute.POST, `${BASE}/projects`, { name: "Idem" }, "i-project")
		).json()) as { id: string };
		const duplicateProject = (await (
			await post(projectsRoute.POST, `${BASE}/projects`, { name: "Idem" }, "i-project")
		).json()) as { id: string };
		assert.equal(duplicateProject.id, project.id);
		assert.equal(count("projects"), 1);

		const task = (await (
			await post(
				tasksRoute.POST,
				`${BASE}/tasks`,
				{ title: "Once", projectId: project.id, dueAt: DUE_TODAY, dueHasTime: true, recurrenceRule: "FREQ=DAILY" },
				"i-task",
			)
		).json()) as TaskBody;
		const duplicateTask = (await (
			await post(
				tasksRoute.POST,
				`${BASE}/tasks`,
				{ title: "Once", projectId: project.id, dueAt: DUE_TODAY, dueHasTime: true, recurrenceRule: "FREQ=DAILY" },
				"i-task",
			)
		).json()) as TaskBody;
		assert.equal(duplicateTask.id, task.id);
		assert.equal(count("tasks"), 1);
		assert.equal(count("reminders"), 1, "the automatic reminder was not duplicated");

		const completed = (await (
			await post(completeRoute.POST, `${BASE}/tasks/${task.id}/complete`, {}, "i-complete")
		).json()) as TaskBody;
		const duplicateComplete = (await (
			await post(completeRoute.POST, `${BASE}/tasks/${task.id}/complete`, {}, "i-complete")
		).json()) as TaskBody;
		assert.deepEqual(duplicateComplete, completed);
		assert.equal(count("task_completions"), 1);
		assert.equal(duplicateTask.completedCount, 0);
	});

	it("scopes the key per device", async () => {
		const first = await tasksRoute.POST(
			request("POST", `${BASE}/tasks`, {
				body: { title: "From the laptop" },
				headers: { "idempotency-key": "same", "x-lh-device-id": "device-a" },
			}),
		);
		const second = await tasksRoute.POST(
			request("POST", `${BASE}/tasks`, {
				body: { title: "From the phone" },
				headers: { "idempotency-key": "same", "x-lh-device-id": "device-b" },
			}),
		);
		assert.equal(first.status, 200);
		assert.equal(second.status, 200);
		assert.equal(count("tasks"), 2);
	});

	it("is 409 when a key is replayed with a different payload", async () => {
		await post(tasksRoute.POST, `${BASE}/tasks`, { title: "Milk" }, "conflict");
		const response = await post(tasksRoute.POST, `${BASE}/tasks`, { title: "Bread" }, "conflict");
		assert.equal(response.status, 409);
		assert.equal(count("tasks"), 1);
	});
});

describe("waffle-changed", () => {
	it("fires once per successful mutation and never for a replay or a refusal", async () => {
		const { events, off } = listen();
		try {
			await post(projectsRoute.POST, `${BASE}/projects`, { name: "Events" }, "e-project");
			assert.equal(events.length, 1);

			await post(projectsRoute.POST, `${BASE}/projects`, { name: "Events" }, "e-project");
			assert.equal(events.length, 1, "a replay writes and emits nothing");

			await post(projectsRoute.POST, `${BASE}/projects`, { name: "" }, "e-bad");
			assert.equal(events.length, 1, "a refusal writes and emits nothing");

			const task = (await (
				await post(tasksRoute.POST, `${BASE}/tasks`, { title: "Evented", dueAt: DUE_TODAY, dueHasTime: true }, "e-task")
			).json()) as TaskBody;
			assert.equal(events.length, 2, "create + its automatic reminder are one fact");

			await post(completeRoute.POST, `${BASE}/tasks/${task.id}/complete`, {}, "e-complete");
			assert.equal(events.length, 3);

			await post(bulkRoute.POST, `${BASE}/tasks/bulk`, { ids: [task.id], patch: { priority: 2 } }, "e-bulk");
			assert.equal(events.length, 4, "one bulk write is one event");

			await taskRoute.DELETE(request("DELETE", `${BASE}/tasks/${task.id}?soft=0`), withId(task.id));
			assert.equal(events.length, 5);
			assert.ok(events.every((event) => event.type === "waffle-changed"));
		} finally {
			off();
		}
	});
});
