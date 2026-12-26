/**
 * Segment 06 · task 06.3 — the Inbox stream and the entry drawer.
 *
 * Render pins (SSR, as everywhere in this project): rows carry the mono
 * date, the prose title, the kind dot, the muted `why`, and the task badge
 * when a linked task is present; the stream groups by local day with
 * Today/Yesterday headings; the drawer shows body/why/tags/task/activity and
 * the copy action. The grouping helpers are pure and pinned directly with an
 * injected clock (the design's "clock is an argument" law).
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	dayLabel,
	groupInboxByDay,
	InboxList,
	localDayKey,
	localTimeLabel,
	type InboxItem,
} from "../components/waffle/inbox-list.tsx";
import { EntryDrawer, ENTRY_KIND_LABEL } from "../components/waffle/entry-drawer.tsx";
import type { Entry, Task } from "../src/core/index.ts";

/** Sun 1 Nov 2026, 12:00 in Asia/Kuala_Lumpur. */
const NOW = new Date("2026-11-01T04:00:00.000Z");

const entry = (over: Partial<Entry> = {}): Entry => ({
	id: "entry-1",
	kind: "note",
	title: "A thought worth keeping",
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

const task = (over: Partial<Task> = {}): Task => ({
	id: "task-1",
	projectId: null,
	sectionId: null,
	parentId: null,
	entryId: "entry-1",
	title: "Call the dentist",
	notes: "",
	dueAt: "2026-11-02T09:00:00.000Z",
	dueHasTime: true,
	dueTimezone: "Asia/Kuala_Lumpur",
	deadlineAt: null,
	durationMin: null,
	priority: 4,
	recurrenceRule: null,
	recurrenceMode: null,
	recurrenceDtstart: null,
	completedAt: null,
	completedCount: 0,
	uncompletable: false,
	orderKey: "a",
	createdAt: "2026-11-01T02:00:00.000Z",
	updatedAt: "2026-11-01T02:00:00.000Z",
	archivedAt: null,
	meta: {},
	...over,
});

function tagOf(html: string, testid: string): string {
	const i = html.indexOf(`data-testid="${testid}"`);
	assert.ok(i >= 0, `missing ${testid}`);
	return html.slice(html.lastIndexOf("<", i), html.indexOf(">", i) + 1);
}

describe("local day helpers (Asia/Kuala_Lumpur)", () => {
	it("keys and stamps a UTC instant in the local zone", () => {
		assert.equal(localDayKey("2026-11-01T02:00:00.000Z"), "2026-11-01");
		// 17:00 UTC on 31 Oct is 01:00 on 1 Nov in Kuala Lumpur.
		assert.equal(localDayKey("2026-10-31T17:00:00.000Z"), "2026-11-01");
		assert.equal(localTimeLabel("2026-11-01T02:00:00.000Z"), "10:00");
	});

	it("labels today, yesterday, and an older day", () => {
		assert.equal(dayLabel("2026-11-01", "2026-11-01"), "Today");
		assert.equal(dayLabel("2026-10-31", "2026-11-01"), "Yesterday");
		assert.equal(dayLabel("2026-10-30", "2026-11-01"), "Fri 30 Oct");
	});

	it("groups preserving newest-first order and the incoming row order", () => {
		const items: InboxItem[] = [
			{ entry: entry({ id: "a", createdAt: "2026-11-01T02:00:00.000Z" }), task: null },
			{ entry: entry({ id: "b", createdAt: "2026-11-01T01:00:00.000Z" }), task: null },
			{ entry: entry({ id: "c", createdAt: "2026-10-31T02:00:00.000Z" }), task: null },
		];
		const days = groupInboxByDay(items, NOW);
		assert.deepEqual(
			days.map((day) => [day.label, day.items.map((item) => item.entry.id)]),
			[
				["Today", ["a", "b"]],
				["Yesterday", ["c"]],
			],
		);
	});
});

describe("InboxList (SSR)", () => {
	const items: InboxItem[] = [
		{
			entry: entry({
				id: "a",
				kind: "solution",
				title: "Fixed the sqlite busy timeout",
				why: "The fix was one pragma",
				createdAt: "2026-11-01T02:00:00.000Z",
				pinned: true,
			}),
			task: null,
		},
		{
			entry: entry({
				id: "b",
				kind: "preference",
				title: "Liked the new serif titles",
				createdAt: "2026-10-31T02:00:00.000Z",
			}),
			task: task(),
		},
	];

	it("renders a row per entry with the mono stamp, prose title, kind dot and why line", () => {
		const html = renderToStaticMarkup(<InboxList items={items} now={NOW} />);
		assert.equal((html.match(/data-testid="inbox-row"/g) ?? []).length, 2);
		assert.ok(html.includes("10:00"), "mono time stamp");
		assert.ok(html.includes("Fixed the sqlite busy timeout"));
		assert.ok(html.includes("Liked the new serif titles"));
		assert.ok(tagOf(html, "inbox-row").includes('data-kind="solution"'));
		assert.ok(html.includes('data-kind="solution"'));
		assert.ok(html.includes('data-kind="preference"'));
		// The title is the human voice (prose), the stamp is chrome (mono).
		assert.ok(html.includes("font-prose"));
		assert.ok(html.includes("font-mono"));
		// The one italic muted why line.
		assert.ok(html.includes("The fix was one pragma"));
		assert.ok(html.includes("italic"));
	});

	it("groups by local day with Today / Yesterday headings", () => {
		const html = renderToStaticMarkup(<InboxList items={items} now={NOW} />);
		assert.equal((html.match(/data-testid="inbox-day"/g) ?? []).length, 2);
		const today = html.indexOf('data-day="2026-11-01"');
		const yesterday = html.indexOf('data-day="2026-10-31"');
		assert.ok(today >= 0 && yesterday > today);
		assert.ok(html.includes(">Today<"));
		assert.ok(html.includes(">Yesterday<"));
	});

	it("the pinned star is the gold glyph", () => {
		const html = renderToStaticMarkup(<InboxList items={items} now={NOW} />);
		const star = html.indexOf('aria-label="Pinned"');
		assert.ok(star >= 0);
		const starTag = html.slice(html.lastIndexOf("<svg", star), html.indexOf(">", star) + 1);
		assert.ok(starTag.includes("text-lh-gold"), starTag);
	});

	it("a linked task renders the small badge and the inline checkbox (and nothing when absent)", () => {
		const html = renderToStaticMarkup(<InboxList items={items} now={NOW} />);
		assert.equal((html.match(/data-testid="inbox-task-badge"/g) ?? []).length, 1);
		const badge = html.slice(html.indexOf('data-testid="inbox-task-badge"'));
		assert.ok(badge.slice(0, 400).includes(">Task<"), badge.slice(0, 400));
		const checkbox = tagOf(html, "inbox-task-checkbox");
		assert.ok(checkbox.includes('type="checkbox"'));
	});

	it("the empty inbox is one quiet line and the capture hint — no illustration", () => {
		const html = renderToStaticMarkup(<InboxList items={[]} now={NOW} />);
		assert.ok(html.includes('data-testid="inbox-empty"'));
		assert.ok(html.includes("Nothing captured yet."));
		assert.ok(html.includes("⌘⇧Space"));
	});
});

describe("EntryDrawer (SSR)", () => {
	it("renders the kind, title, body, why, tags, collection, linked task and activity", () => {
		const html = renderToStaticMarkup(
			<EntryDrawer
				entry={entry({
					kind: "preference",
					title: "The serif titles",
					body: "Reading prose at 16px with CMU headings.",
					why: "It reads like a book.",
					pinned: true,
				})}
				task={task()}
				tags={["design", "typography"]}
				collection="Things I liked"
				activity={[{ at: "2026-11-01T02:00:00.000Z", kind: "entry.created" }]}
			/>,
		);
		const drawer = tagOf(html, "entry-drawer");
		assert.ok(drawer.includes('aria-label="Entry"'));
		assert.ok(html.includes(ENTRY_KIND_LABEL.preference));
		assert.ok(html.includes("The serif titles"));
		assert.ok(html.includes("Reading prose at 16px with CMU headings."));
		assert.ok(html.includes("It reads like a book."));
		assert.ok(html.includes('data-testid="entry-drawer-tags"'));
		assert.ok(html.includes("design") && html.includes("typography"));
		assert.ok(html.includes("Things I liked"));
		assert.ok(html.includes("Call the dentist"));
		assert.ok(html.includes('data-testid="entry-drawer-activity"'));
		assert.ok(html.includes("Copy text"));
	});

	it("renders nothing when no entry is selected", () => {
		const html = renderToStaticMarkup(<EntryDrawer entry={null} />);
		assert.equal(html, "");
	});
});

describe("the routes", () => {
	it("/inbox mounts the connected surface and /memory is the quiet placeholder", async () => {
		const inbox = await import("../app/inbox/page.tsx");
		const memory = await import("../app/memory/page.tsx");
		const inboxElement = inbox.default() as React.ReactElement;
		assert.equal(inboxElement.type, (await import("../components/waffle/inbox-list.tsx")).InboxSurface);
		const memoryHtml = renderToStaticMarkup(React.createElement(memory.default));
		assert.ok(memoryHtml.includes('data-testid="memory-placeholder"'));
		assert.ok(memoryHtml.includes("Memory"));
		assert.ok(memoryHtml.includes("⌘⇧Space"));
	});
});
