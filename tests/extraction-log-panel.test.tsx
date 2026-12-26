import React from "react";
(globalThis as Record<string, unknown>).React = React;

import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
	ExtractionLogPanel,
	JournalLine,
	formatJournalTime,
	journalStageTag,
} from "../components/extraction-log-panel.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import type { ExtractionLogEntry } from "../src/core";

/**
 * The extraction-log panel's render pins (waffle fork, docs/waffle.md
 * #15): the pure helpers, the line renderer, and the closed drawer
 * rendering nothing. The open drawer's live fetch chain is Playwright's
 * beat (same split as the extraction-coverage surfaces).
 */

const entry = (over: Partial<ExtractionLogEntry> = {}): ExtractionLogEntry => ({
	seq: 7,
	at: Date.parse("2026-10-30T09:05:03+08:00"),
	jobKey: "src_abc#2",
	sourceId: "src_abc",
	kind: "notes",
	stage: "audit",
	level: "info",
	message: "auditor start — 18 proposition(s) vs 42 graph node(s)",
	...over,
});

describe("formatJournalTime", () => {
	it("renders zero-padded local HH:MM:SS", () => {
		assert.equal(formatJournalTime(Date.parse("2026-10-30T09:05:03+08:00")), "09:05:03");
		const d = new Date(Date.parse("2026-10-30T17:42:11Z"));
		const p = (n: number) => String(n).padStart(2, "0");
		assert.equal(formatJournalTime(d.getTime()), `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`);
	});
});

describe("journalStageTag", () => {
	it("maps every stage, consolidation reading as synth", () => {
		assert.equal(journalStageTag("pipeline"), "pipeline");
		assert.equal(journalStageTag("queue"), "queue");
		assert.equal(journalStageTag("extract"), "extract");
		assert.equal(journalStageTag("audit"), "audit");
		assert.equal(journalStageTag("merge"), "merge");
		assert.equal(journalStageTag("consolidate"), "synth");
	});
});

describe("JournalLine", () => {
	it("renders time, stage, job chip, message, and level data attributes", () => {
		const html = renderToStaticMarkup(React.createElement(JournalLine, { entry: entry() }));
		assert.match(html, /data-level="info"/);
		assert.match(html, /data-stage="audit"/);
		assert.match(html, /09:05:03/);
		assert.match(html, /audit/);
		assert.match(html, /src_abc#2/);
		assert.match(html, /auditor start/);
	});
	it("error lines carry the error level", () => {
		const html = renderToStaticMarkup(
			React.createElement(JournalLine, { entry: entry({ level: "error", message: "pipeline failed: boom" }) }),
		);
		assert.match(html, /data-level="error"/);
		assert.match(html, /pipeline failed/);
	});
});

describe("ExtractionLogPanel", () => {
	it("renders nothing while closed (the default)", () => {
		const html = renderToStaticMarkup(
			React.createElement(ServerEventsProvider, {
				connect: () => ({ close: () => {}, onOpen: () => {}, onEvent: () => {} }),
				children: React.createElement(ExtractionLogPanel),
			}),
		);
		assert.equal(html, "");
	});
});
