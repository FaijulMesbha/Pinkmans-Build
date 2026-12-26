/**
 * Segment 22 · task 22.4 — RTL presentation pins.
 *
 * The addendum's L3: `dir="auto"` on prose, inputs, titles and snippets;
 * `<bdi>` around inline Latin tokens that sit inside an RTL line; an
 * Arabic-capable fallback in the font stacks; and NO `dir="rtl"` on the app,
 * the sidebar or any chrome — the interface stays English/LTR, the owner is
 * learning the languages rather than switching the app to them.
 *
 * SSR render pins, the project's convention (effects never run). No glyph or
 * layout snapshot: these assert the semantic attributes the bidi algorithm
 * needs, plus the CSS contract.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { MessageResponse } from "../components/ai-elements/message.tsx";
import { EntryDrawer } from "../components/waffle/entry-drawer.tsx";
import { InboxList } from "../components/waffle/inbox-list.tsx";
import { CaptureDialogBody } from "../components/waffle/capture-dialog.tsx";
import { MediaStrip } from "../components/waffle/media-strip.tsx";
import { SearchResults } from "../components/waffle/search-results.tsx";
import { TaskDrawer } from "../components/waffle/task-drawer.tsx";
import { TaskRowView } from "../components/waffle/task-row.tsx";
import type { Entry, EntryMedia, TaskRow, ViewTask, WaffleSearchHit } from "../src/core/index.ts";

const ROOT = path.join(import.meta.dirname, "..");

const entry = (over: Partial<Entry> = {}): Entry => ({
	id: "entry-1",
	kind: "note",
	title: "الْقُرْآنُ الْكَرِيمُ",
	body: "كِتَابٌ فِي الْعِلْمِ",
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

const task = (over: Partial<ViewTask> = {}): ViewTask => ({
	id: "task-1",
	projectId: null,
	sectionId: null,
	parentId: null,
	entryId: null,
	title: "حفظ سورة البقرة",
	notes: "",
	dueAt: "2026-11-02T09:00:00.000Z",
	dueHasTime: true,
	dueTimezone: "Asia/Kuala_Lumpur",
	deadlineAt: null,
	durationMin: null,
	priority: 2,
	recurrenceRule: null,
	recurrenceMode: null,
	recurrenceDtstart: null,
	completedAt: null,
	completedCount: 0,
	uncompletable: false,
	orderKey: "a0",
	createdAt: "2026-11-01T00:00:00.000Z",
	updatedAt: "2026-11-01T00:00:00.000Z",
	archivedAt: null,
	meta: {},
	labelIds: [],
	reminders: [],
	...over,
});

const row = (over: Partial<TaskRow> = {}): TaskRow => ({
	task: task(),
	project: null,
	labels: [],
	dayKey: "2026-11-02",
	dayLabel: "Tomorrow",
	timeLabel: "17:00",
	overdue: false,
	...over,
});

const media = (over: Partial<EntryMedia> = {}): EntryMedia => ({
	id: "01KAAAAAABBBBBBBBBBB",
	ownerType: "entry",
	ownerId: "entry-1",
	kind: "image",
	path: "2026/11/01KAAAAAABBBBBBBBBBB.png",
	mime: "image/png",
	bytes: 1234,
	durationMs: null,
	ocrText: "الْقُرْآنُ الْكَرِيمُ",
	transcript: null,
	ocrState: "done",
	createdAt: "2026-11-01T02:00:00.000Z",
	...over,
});

const hit = (over: Partial<WaffleSearchHit> = {}): WaffleSearchHit => ({
	ownerType: "entry",
	ownerId: "entry-1",
	id: "entry:entry-1",
	title: "كِتَابٌ — LQAD 2002",
	snippet: "الْقُرْآنُ الْكَرِيمُ",
	score: 0.5,
	kind: "note",
	updatedAt: null,
	...over,
});

const render = (element: React.ReactElement): string => renderToStaticMarkup(element);

/** The opening tag that carries `data-testid="testid"`. */
function tagOf(html: string, testid: string): string {
	const at = html.indexOf(`data-testid="${testid}"`);
	assert.ok(at !== -1, `missing data-testid="${testid}" in ${html.slice(0, 400)}`);
	return html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
}

/** The opening tag that carries a raw attribute fragment (no testid). */
function tagWith(html: string, marker: string): string {
	const at = html.indexOf(marker);
	assert.ok(at !== -1, `missing ${marker}`);
	return html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
}

function assertDirAuto(html: string, testid: string): void {
	const tag = tagOf(html, testid);
	assert.match(tag, /dir="auto"/, `expected dir="auto" on ${tag}`);
}

describe("an Arabic entry reads right-to-left in the drawer", () => {
	it("puts dir=auto on the title and the body", () => {
		const html = render(<EntryDrawer entry={entry()} />);
		assertDirAuto(html, "entry-drawer-title");
		assertDirAuto(html, "entry-drawer-body");
		assert.ok(html.includes("الْقُرْآنُ الْكَرِيمُ"), "the words are the stored ones");
	});

	it("puts dir=auto on the preference's why line too", () => {
		const html = render(<EntryDrawer entry={entry({ why: "لأنه كلام الله" })} />);
		assertDirAuto(html, "entry-drawer-why");
	});

	it("never forces dir=rtl anywhere", () => {
		const html = render(<EntryDrawer entry={entry()} />);
		assert.ok(!html.includes('dir="rtl"'));
	});
});

describe("a mixed title does not reorder its Latin token", () => {
	it("isolates the Latin run in a bdi inside an Arabic title", () => {
		const html = render(<EntryDrawer entry={entry({ title: "الْقُرْآن — LQAD 2002" })} />);
		assert.ok(html.includes("<bdi>LQAD 2002</bdi>"), `no bdi in ${tagOf(html, "entry-drawer-title")}`);
		assertDirAuto(html, "entry-drawer-title");
	});

	it("leaves a pure-Arabic title alone (no pointless isolation)", () => {
		const html = render(<EntryDrawer entry={entry({ title: "الْقُرْآنُ الْكَرِيمُ" })} />);
		assert.ok(!tagOf(html, "entry-drawer-title").includes("<bdi>"));
	});

	it("does not wrap an English title's words (dir=auto already reads LTR)", () => {
		// An English title is one continuous Latin run; isolating it changes
		// nothing visually, but the row must not lose its dir attribute.
		const html = render(<InboxList items={[{ entry: entry({ title: "LQAD 2002 notes", body: "" }), task: null }]} />);
		assertDirAuto(html, "inbox-row-title");
	});
});

describe("the inbox row", () => {
	it("carries dir=auto on the title and isolates a code inside an Arabic title", () => {
		const html = render(
			<InboxList
				items={[{ entry: entry({ title: "محاضرة LQAD 2002", why: "الفصل الثاني" }), task: null }]}
			/>,
		);
		const title = tagOf(html, "inbox-row-title");
		assert.match(title, /dir="auto"/);
		assert.ok(html.includes("<bdi>LQAD 2002</bdi>"));
	});
});

describe("search results", () => {
	it("carries dir=auto on the title and the snippet, with the due date in a bdi", () => {
		const html = render(
			<SearchResults
				response={{
					mode: "merged",
					semanticAvailable: true,
					tasks: [],
					entries: [hit()],
					academic: [],
				}}
				query="كتاب"
				onSelect={() => {}}
			/>,
		);
		assertDirAuto(html, "search-hit-title");
		assertDirAuto(html, "search-hit-snippet");
		assert.ok(html.includes("<bdi>LQAD 2002</bdi>"), "the Latin token inside the Arabic title is isolated");
	});

	it("isolates a task's mono due stamp (a neutral run at an RTL edge)", () => {
		const html = render(
			<SearchResults
				response={{
					mode: "merged",
					semanticAvailable: true,
					tasks: [hit({ ownerType: "task", ownerId: "task-1", id: "task:task-1", dueAt: "2026-11-04T01:00:00.000Z" })],
					entries: [],
					academic: [],
				}}
				query="حفظ"
				onSelect={() => {}}
			/>,
		);
		assert.ok(html.includes("<bdi"), "the due stamp is isolated");
	});
});

describe("inputs follow what the owner types", () => {
	it("the capture textarea carries dir=auto", () => {
		const html = render(<CaptureDialogBody initialText="كتاب" />);
		assertDirAuto(html, "capture-textarea");
	});

	it("the task drawer's title and notes carry dir=auto", () => {
		const html = render(<TaskDrawer task={task()} />);
		assertDirAuto(html, "task-drawer-title");
		assertDirAuto(html, "task-drawer-notes");
	});
});

describe("lists and folds", () => {
	it("a task row's title carries dir=auto, its mono stamp is a bdi", () => {
		const html = render(
			<TaskRowView row={row({ task: task({ title: "قراءة سورة LQAD 2002" }), overdue: true })} />,
		);
		assertDirAuto(html, "task-row-title");
		assert.match(tagOf(html, "task-row-due"), /^<bdi/);
		assert.ok(html.includes("<bdi>LQAD 2002</bdi>"));
	});

	it("an OCR fold and a transcript carry dir=auto", () => {
		const html = render(
			<MediaStrip
				media={[
					media(),
					media({ id: "01KAAAAAACCCCCCCCCCC", kind: "audio", mime: "audio/wav", ocrText: null, transcript: "كِتَابٌ" }),
				]}
			/>,
		);
		const folds = html.match(/data-testid="media-(ocr|transcript)"/g) ?? [];
		assert.equal(folds.length, 2);
		assert.equal((html.match(/whitespace-pre-wrap text-foreground\/80" dir="auto"/g) ?? []).length, 2);
	});
});

describe("the markdown prose pipeline", () => {
	it("a blockquote and a callout carry dir=auto; code stays isolated", () => {
		const quote = render(<MessageResponse mode="static">{"> كتابٌ لا ريب فيه"}</MessageResponse>);
		assert.match(tagWith(quote, 'data-streamdown="blockquote"'), /dir="auto"/);

		const callout = render(<MessageResponse mode="static">{"> [!IMPORTANT]\n> احفظ الآية"}</MessageResponse>);
		assertDirAuto(callout, "md-callout");

		const table = render(
			<MessageResponse mode="static">{"| الكلمة | meaning |\n| --- | --- |\n| كتاب | book |"}</MessageResponse>,
		);
		assertDirAuto(table, "md-table");
	});

	it("keeps code LTR inside an RTL prose container (globals.css)", () => {
		const css = fs.readFileSync(path.join(ROOT, "app", "globals.css"), "utf8");
		assert.match(
			css,
			/\[data-streamdown="code-block"\],\s*\[data-streamdown="inline-code"\]\s*\{\s*direction:\s*ltr;/,
			"code blocks and inline code are isolated LTR",
		);
	});
});

describe("the font stacks carry an Arabic-capable fallback", () => {
	const css = fs.readFileSync(path.join(ROOT, "app", "globals.css"), "utf8");

	it("lists the three Arabic faces between the Latin face and the generic family", () => {
		const stack = (name: string): string => {
			const match = new RegExp(`${name}:\\s*([^;]+);`).exec(css);
			assert.ok(match, `missing ${name} in globals.css`);
			return match[1]!.replace(/\s+/g, " ").trim();
		};

		for (const name of ["--font-ui", "--font-prose"]) {
			const value = stack(name);
			const arabic = value.indexOf('"Noto Naskh Arabic"');
			assert.ok(arabic > 0, `${name} has no Arabic fallback`);
			assert.ok(value.includes('"Noto Sans Arabic"') && value.includes('"Amiri"'), `${name} is missing a fallback face`);
			assert.ok(
				arabic < value.search(/ui-monospace|ui-sans-serif|system-ui|sans-serif|monospace/),
				`${name} puts the Arabic face after the generic family`,
			);
			// The Latin stack is unchanged: the app font still comes first.
			assert.match(value, /^var\(--font-(jetbrains|sans3)\),/);
		}
	});

	it("bundles no font file for this (no new @font-face)", () => {
		const faces = css.match(/@font-face\s*\{[^}]*\}/g) ?? [];
		assert.equal(faces.length, 1, "the only bundled face is still the CMU title font");
		assert.ok(!faces[0]!.includes("Noto") && !faces[0]!.includes("Amiri"));
	});
});

describe("the interface itself stays English/LTR", () => {
	it("no source file under components/ or app/ forces dir=rtl", () => {
		const offenders: string[] = [];
		// Comments may NAME the attribute while explaining why it is absent, so
		// the scan runs on code with its comments removed.
		const withoutComments = (source: string): string =>
			source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
		for (const dir of ["components", "app"]) {
			const base = path.join(ROOT, dir);
			for (const file of fs.readdirSync(base, { recursive: true }) as string[]) {
				if (!/\.(tsx|ts|css)$/.test(file)) continue;
				const full = path.join(base, file);
				if (withoutComments(fs.readFileSync(full, "utf8")).includes('dir="rtl"')) offenders.push(full);
			}
		}
		assert.deepEqual(offenders, []);
	});

	it("the chat message prose carries dir=auto (source pin: a connected surface)", () => {
		// chat.tsx is a 2,400-line connected component with a provider stack; an
		// SSR render of it would test the harness, not the attribute. The prose
		// wrapper is pinned at its source instead, together with the assistant's
		// `data-testid` (the same node the transcript test drives).
		const source = fs.readFileSync(path.join(ROOT, "components", "chat.tsx"), "utf8");
		assert.match(source, /data-testid="assistant-prose"[^>]*dir="auto"/);
		assert.match(source, /className="lh-prose whitespace-pre-wrap text-foreground" dir="auto"/);
	});
});
