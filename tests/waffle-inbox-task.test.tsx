/**
 * Segment 26 · task 26.1 — the Inbox task badge has a source.
 *
 * The entries LIST now carries a compact `task: { id, completedAt, dueAt } |
 * null` per entry, resolved with ONE query for the page's ids (no N+1). The
 * render pin proves the row's badge/checkbox read that field, and the route
 * pin proves a completion through the row's own route flips the stamp the
 * next list read returns.
 *
 * Hermetic: LH_DATA_DIR is set before the first import; the handlers are
 * driven directly (Request in, Response out), the segment-05/09 convention.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "waffle-inbox-task-test-"));
process.env.LH_DATA_DIR = DATA_DIR;

const { PATHS } = await import("../config.ts");
const { resetWaffleDbForTest } = await import("../src/server/waffle/db.ts");
const { createEntry } = await import("../src/server/waffle/entries.ts");
const entriesRoute = await import("../app/api/waffle/entries/route.ts");
const completeRoute = await import("../app/api/waffle/tasks/[id]/complete/route.ts");
const { InboxList } = await import("../components/waffle/inbox-list.tsx");
type Entry = import("../src/core/waffle/types.ts").Entry;
type InboxTaskLink = import("../components/waffle/inbox-list.tsx").InboxTaskLink;

function freshDb(): void {
	resetWaffleDbForTest();
	for (const suffix of ["", "-wal", "-shm"]) {
		fs.rmSync(PATHS.waffleDb + suffix, { force: true });
	}
}

beforeEach(freshDb);

after(() => {
	resetWaffleDbForTest();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

interface EntryWithTask extends Entry {
	task: InboxTaskLink | null;
}

async function readEntries(): Promise<EntryWithTask[]> {
	const response = await entriesRoute.GET(
		new Request("http://localhost/api/waffle/entries?limit=100&includeArchived=0"),
	);
	assert.equal(response.status, 200);
	const body = (await response.json()) as { entries: EntryWithTask[] };
	return body.entries;
}

function withId(id: string): { params: Promise<{ id: string }> } {
	return { params: Promise.resolve({ id }) };
}

describe("GET /api/waffle/entries carries the linked task (26.1)", () => {
	it("returns the compact task for a capture that produced one", async () => {
		const created = createEntry({
			text: "call the dentist tomorrow 5pm",
			idempotencyKey: "inbox-task-1",
		});
		assert.ok(created.task !== null, "the capture produced a task");

		const [row] = await readEntries();
		assert.ok(row !== undefined);
		assert.equal(row.id, created.entry.id);
		assert.deepEqual(row.task, {
			id: created.task.id,
			completedAt: null,
			dueAt: created.task.dueAt,
		});
		// The link is compact by contract: no title, notes, or labels ride the
		// list payload.
		assert.deepEqual(Object.keys(row.task ?? {}).sort(), ["completedAt", "dueAt", "id"]);
	});

	it("returns null for an entry with no linked task", async () => {
		const plain = createEntry({ text: "a passing thought", idempotencyKey: "inbox-task-2" });
		assert.equal(plain.task, null);

		const [row] = await readEntries();
		assert.ok(row !== undefined);
		assert.equal(row.id, plain.entry.id);
		assert.equal(row.task, null);
	});

	it("flips the stamp when the row's checkbox completes through the task route", async () => {
		const created = createEntry({
			text: "call the dentist tomorrow 5pm",
			idempotencyKey: "inbox-task-3",
		});
		assert.ok(created.task !== null);

		const completed = await completeRoute.POST(
			new Request(`http://localhost/api/waffle/tasks/${created.task.id}/complete`, {
				method: "POST",
				headers: { "idempotency-key": "inbox-task-3-complete" },
			}),
			withId(created.task.id),
		);
		assert.equal(completed.status, 200);

		const [row] = await readEntries();
		assert.ok(row?.task !== null && row?.task !== undefined);
		assert.equal(row.task.id, created.task.id);
		assert.ok(row.task.completedAt !== null, "the completed stamp reaches the list");
	});
});

describe("the Inbox row renders the badge from that field", () => {
	const entry = (over: Partial<Entry> = {}): Entry => ({
		id: "entry-1",
		kind: "capture",
		title: "Call the dentist",
		body: "",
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

	function checkboxTag(html: string): string {
		const at = html.indexOf('data-testid="inbox-task-checkbox"');
		assert.ok(at >= 0, "missing the badge checkbox");
		return html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
	}

	it("shows the badge and reflects the completed stamp", () => {
		const pending = renderToStaticMarkup(
			<InboxList
				items={[{ entry: entry(), task: { id: "t1", completedAt: null, dueAt: null } }]}
				now={new Date("2026-11-01T04:00:00.000Z")}
				onToggleTask={() => {}}
			/>,
		);
		assert.equal((pending.match(/data-testid="inbox-task-badge"/g) ?? []).length, 1);
		assert.ok(checkboxTag(pending).includes("type=\"checkbox\""));
		assert.ok(!checkboxTag(pending).includes("checked"));

		const done = renderToStaticMarkup(
			<InboxList
				items={[
					{
						entry: entry({ title: "Call the dentist (done)" }),
						task: { id: "t1", completedAt: "2026-11-01T03:00:00.000Z", dueAt: null },
					},
				]}
				now={new Date("2026-11-01T04:00:00.000Z")}
				onToggleTask={() => {}}
			/>,
		);
		assert.ok(checkboxTag(done).includes("checked"));
	});

	it("renders no badge when the entry has no task", () => {
		const html = renderToStaticMarkup(
			<InboxList
				items={[{ entry: entry({ title: "A passing thought" }), task: null }]}
				now={new Date("2026-11-01T04:00:00.000Z")}
			/>,
		);
		assert.equal((html.match(/data-testid="inbox-task-badge"/g) ?? []).length, 0);
	});
});
