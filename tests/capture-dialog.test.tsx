/**
 * Segment 06 · task 06.2 — the capture dialog's render pins and the pure
 * contracts behind it.
 *
 * SSR is the project's component-test convention: effects don't run, so the
 * dialog body renders its initial state and the test reads the markup. The
 * behaviour that matters without a DOM is pure and pinned directly — the
 * preview line (built from segment 03's parser), the Enter/Escape key
 * contract, the four open events, and the outbox round-trip an offline save
 * makes (queue → pending count → undo).
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	captureKeyAction,
	capturePreview,
	CaptureDialogBody,
	previewLine,
	WAFFLE_CAPTURE_EVENT,
	WAFFLE_KBD_CAPTURE_EVENT,
	WAFFLE_KBD_QUICK_CAPTURE_EVENT,
	WAFFLE_QUICK_CAPTURE_EVENT,
} from "../components/waffle/capture-dialog.tsx";
import { CAPTURE_CHIPS, TypeChips } from "../components/waffle/type-chips.tsx";
import {
	WAFFLE_CAPTURE_EVENT as NAV_CAPTURE_EVENT,
	WAFFLE_KBD_CAPTURE_EVENT as NAV_KBD_CAPTURE_EVENT,
	WAFFLE_KBD_QUICK_CAPTURE_EVENT as NAV_KBD_QUICK_CAPTURE_EVENT,
	WAFFLE_QUICK_CAPTURE_EVENT as NAV_QUICK_CAPTURE_EVENT,
} from "../components/waffle/nav.tsx";
import {
	enqueue,
	newOutboxKey,
	pendingCount,
	remove,
	resetOutboxForTest,
} from "../lib/outbox.ts";

/** Sun 1 Nov 2026, 10:00 in Asia/Kuala_Lumpur (the design's one zone). */
const NOW = new Date("2026-11-01T02:00:00.000Z");

function tagOf(html: string, testid: string): string {
	const i = html.indexOf(`data-testid="${testid}"`);
	assert.ok(i >= 0, `missing ${testid}`);
	return html.slice(html.lastIndexOf("<", i), html.indexOf(">", i) + 1);
}

beforeEach(() => resetOutboxForTest());

describe("the preview line (built from the pure parser)", () => {
	it("renders the parsed due date/time, project token and priority — the design's example shape", () => {
		const parsed = capturePreview("practice piano tomorrow 5pm #math201 !2", {
			now: NOW,
			projects: [{ id: "p1", name: "math201" }],
		});
		assert.equal(parsed.line, "Mon 2 Nov, 17:00 · #math201 · P2");
	});

	it("a date without a time shows the day only", () => {
		const parsed = capturePreview("read friday", { now: NOW });
		assert.equal(parsed.line, "Fri 6 Nov");
		assert.equal(parsed.parsed.dueHasTime, false);
	});

	it("a recurrence keeps the words the parser claimed", () => {
		const parsed = capturePreview("every day drink water", { now: NOW });
		assert.equal(parsed.line, "every day");
		assert.equal(parsed.parsed.dueAt, null);
	});

	it("smart dates off: the same words are a plain note (no preview)", () => {
		const parsed = capturePreview("call dentist tomorrow 5pm", { now: NOW, smartDates: false });
		assert.equal(parsed.line, "");
		assert.equal(parsed.parsed.dueAt, null);
	});

	it("nothing parsed → no line at all", () => {
		assert.equal(capturePreview("a quiet thought", { now: NOW }).line, "");
	});

	it("previewLine is exported for the same contract", () => {
		const { parsed } = capturePreview("water every day", { now: NOW });
		assert.equal(previewLine("water every day", parsed), "every day");
	});
});

describe("the key contract", () => {
	it("Enter saves; Shift/⌘-Enter stay newlines; Escape closes; IME composition is untouched", () => {
		assert.equal(captureKeyAction({ key: "Enter" }), "save");
		assert.equal(captureKeyAction({ key: "Enter", shiftKey: true }), null);
		assert.equal(captureKeyAction({ key: "Enter", metaKey: true }), null);
		assert.equal(captureKeyAction({ key: "Enter", ctrlKey: true }), null);
		assert.equal(captureKeyAction({ key: "Enter", altKey: true }), null);
		assert.equal(captureKeyAction({ key: "Enter", isComposing: true }), null);
		assert.equal(captureKeyAction({ key: "Escape" }), "close");
		assert.equal(captureKeyAction({ key: "a" }), null);
	});
});

describe("CaptureDialogBody (SSR — the open state)", () => {
	const html = () =>
		renderToStaticMarkup(
			<CaptureDialogBody
				chip="capture"
				initialText="practice piano tomorrow 5pm #math201 !2"
				now={NOW}
				projects={[{ id: "p1", name: "math201" }]}
			/>,
		);

	it("is a centered dialog with the one prose textarea (lh-input)", () => {
		const markup = html();
		const dialog = tagOf(markup, "capture-dialog");
		assert.ok(dialog.includes('role="dialog"'));
		assert.ok(dialog.includes('aria-modal="true"'));
		assert.ok(dialog.includes('aria-label="Capture"'));
		assert.ok(tagOf(markup, "capture-textarea").includes("lh-input"));
	});

	it("renders the five type chips in order, with the Task chip preselected", () => {
		const markup = html();
		assert.deepEqual(
			CAPTURE_CHIPS.map((chip) => chip.label),
			["Task", "Solution", "Preference", "Note", "Win"],
		);
		const positions = CAPTURE_CHIPS.map((chip) =>
			markup.indexOf(`data-testid="capture-chip-${chip.value}"`),
		);
		for (const [i, position] of positions.entries()) {
			assert.ok(position >= 0, `${CAPTURE_CHIPS[i]!.label} missing`);
			if (i > 0) assert.ok(position > positions[i - 1]!, "chips out of order");
		}
		assert.ok(tagOf(markup, "capture-chip-capture").includes('aria-pressed="true"'));
		assert.ok(tagOf(markup, "capture-chip-note").includes('aria-pressed="false"'));
	});

	it("renders the mono preview line from parseCapture", () => {
		const markup = html();
		const preview = tagOf(markup, "capture-preview");
		assert.ok(preview.includes("text-xs"), preview);
		assert.ok(markup.includes("Mon 2 Nov, 17:00 · #math201 · P2"));
	});

	it("photo and mic are the working attachment controls (segment 07)", () => {
		const markup = renderToStaticMarkup(
			<CaptureDialogBody now={NOW} projects={[{ id: "p1", name: "math201" }]} voiceReady />,
		);
		const photo = tagOf(markup, "capture-photo");
		assert.ok(!photo.includes("disabled"), photo);
		assert.ok(photo.includes("Attach a photo"), photo);
		const mic = tagOf(markup, "capture-mic");
		assert.ok(!mic.includes("disabled"), mic);
		assert.ok(mic.includes("Record voice"), mic);
		// The photo picker takes only the allowlist's image mimes and stays
		// hidden behind the icon.
		const input = tagOf(markup, "capture-photo-input");
		assert.ok(input.includes('type="file"'), input);
		assert.ok(input.includes('accept="image/png,image/jpeg,image/webp"'), input);
		assert.ok(input.includes("hidden"), input);
	});

	it("hides the mic when no Deepgram key is stored (nothing can transcribe it)", () => {
		const markup = renderToStaticMarkup(<CaptureDialogBody now={NOW} voiceReady={false} />);
		assert.ok(!markup.includes('data-testid="capture-mic"'), "no voice affordance without a key");
		assert.ok(markup.includes('data-testid="capture-photo"'), "the photo picker stays");
	});

	it("no chips selected on the auto-detect open (⌘⇧Space path)", () => {
		const markup = renderToStaticMarkup(<CaptureDialogBody now={NOW} />);
		for (const chip of CAPTURE_CHIPS) {
			assert.ok(
				tagOf(markup, `capture-chip-${chip.value}`).includes('aria-pressed="false"'),
				`${chip.label} must be unselected`,
			);
		}
		assert.ok(!markup.includes('data-testid="capture-why"'), "the why line waits for a preference save");
		assert.ok(!markup.includes('data-testid="capture-saved"'), "no save strip before a save");
	});
});

describe("TypeChips", () => {
	it("marks exactly the given chip as pressed", () => {
		const markup = renderToStaticMarkup(<TypeChips value="note" onChange={() => {}} />);
		assert.ok(tagOf(markup, "capture-chip-note").includes('aria-pressed="true"'));
		assert.ok(tagOf(markup, "capture-chip-capture").includes('aria-pressed="false"'));
	});
});

describe("the open-event seam (nav ↔ dialog)", () => {
	it("the nav and the dialog spell the four events identically", () => {
		assert.equal(WAFFLE_CAPTURE_EVENT, "lh:waffle-capture");
		assert.equal(WAFFLE_QUICK_CAPTURE_EVENT, "lh:waffle-quick-add");
		assert.equal(WAFFLE_KBD_CAPTURE_EVENT, "lh:kbd-capture");
		assert.equal(WAFFLE_KBD_QUICK_CAPTURE_EVENT, "lh:kbd-quick-add");
		assert.equal(NAV_CAPTURE_EVENT, WAFFLE_CAPTURE_EVENT);
		assert.equal(NAV_QUICK_CAPTURE_EVENT, WAFFLE_QUICK_CAPTURE_EVENT);
		assert.equal(NAV_KBD_CAPTURE_EVENT, WAFFLE_KBD_CAPTURE_EVENT);
		assert.equal(NAV_KBD_QUICK_CAPTURE_EVENT, WAFFLE_KBD_QUICK_CAPTURE_EVENT);
	});
});

describe("outbox-only save → pending → undo", () => {
	it("keeps the capture queued (the host is away) and Undo pops it", async () => {
		const key = newOutboxKey();
		await enqueue({ kind: "capture", idempotencyKey: key, text: "offline thought", chip: null });
		assert.equal(await pendingCount(), 1, "an offline save stays pending");
		assert.equal(await remove(key), true, "undo removes the queued op");
		assert.equal(await pendingCount(), 0);
	});
});

describe("the seen-before probe", () => {
	it("asks the supported mode and reads the route's grouped answer", async () => {
		const { fetchSeenBefore } = await import("../components/waffle/capture-dialog.tsx");
		let asked = "";
		const hits = await fetchSeenBefore("piano practice", (async (input: string | URL | Request) => {
			asked = String(input);
			return Response.json({
				mode: "meaning",
				semanticAvailable: false,
				tasks: [{ title: "piano practice" }],
				entries: [{ title: "practice log", snippet: "…" }],
				academic: [],
				materials: [],
			});
		}) as typeof fetch);
		assert.match(asked, /mode=meaning/);
		assert.deepEqual(hits.map((hit) => hit.title), ["piano practice", "practice log"]);
	});
});
