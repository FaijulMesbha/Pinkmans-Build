/**
 * Segment 24 · task 24.3 — the language picker, the session chip, and the
 * course's "start a session in this language".
 *
 * Presentational pins (renderToStaticMarkup) plus the two write seams:
 * the chip's settings PUT carries the current model/thinking alongside the
 * language (the route is replace-whole) and is sent exactly once; the
 * course action creates a chat with `courses.language` stamped; the draft
 * create carries the picker's choice.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Course, Term } from "../src/core/waffle/types.ts";
import {
	LANGUAGE_OPTIONS,
	LanguagePicker,
	SessionLanguageChip,
	languageChipLabel,
	saveSessionLanguage,
} from "../components/chat.tsx";
import { startDraftSession } from "../components/new-session.tsx";
import { CoursePage, startCourseSession } from "../components/waffle/academic/course-page.tsx";

const render = (element: React.ReactElement): string => renderToStaticMarkup(element);

function course(over: Partial<Course> = {}): Course {
	return {
		id: "c-1",
		termId: "t-1",
		code: "LQAD 2002",
		title: "Arabic Reading",
		instructor: "Ustaz",
		credits: 3,
		color: null,
		notes: null,
		language: "ar",
		archivedAt: null,
		createdAt: "2026-11-01T00:00:00.000Z",
		...over,
	};
}

const term: Term = {
	id: "t-1",
	name: "Semester 2",
	startDate: "2026-10-01",
	endDate: "2027-02-01",
	kind: "semester",
};

/** A fetch double: records the calls, answers with the given body. */
function fakeFetch(body: unknown, ok = true) {
	const calls: { url: string; method: string; body: unknown }[] = [];
	const f = (async (url: string, init?: RequestInit) => {
		calls.push({
			url: String(url),
			method: init?.method ?? "GET",
			body: init?.body ? JSON.parse(String(init.body)) : undefined,
		});
		return new Response(JSON.stringify(body), { status: ok ? 200 : 500 });
	}) as typeof fetch;
	return { f, calls };
}

describe("the language vocabulary", () => {
	it("the chip text is the quiet AR / MS / EN", () => {
		assert.equal(languageChipLabel("ar"), "AR");
		assert.equal(languageChipLabel("ms"), "MS");
		assert.equal(languageChipLabel("en"), "EN");
		assert.equal(languageChipLabel(null), "EN");
		assert.equal(languageChipLabel(undefined), "EN");
	});

	it("the picker offers None / Arabic / Bahasa Melayu, in that order", () => {
		assert.deepEqual(
			LANGUAGE_OPTIONS.map((option) => option.label),
			["None", "Arabic", "Bahasa Melayu"],
		);
		assert.deepEqual(
			LANGUAGE_OPTIONS.map((option) => option.value),
			[null, "ar", "ms"],
		);
	});
});

describe("the picker (the draft)", () => {
	it("renders the three options with the current one pressed", () => {
		const html = render(
			React.createElement(LanguagePicker, { value: "ar", onChange: () => {} }),
		);
		assert.ok(html.includes('data-testid="language-picker"'));
		assert.ok(html.includes('data-testid="language-picker-none"'));
		assert.ok(html.includes('data-testid="language-picker-ar"'));
		assert.ok(html.includes('data-testid="language-picker-ms"'));
		assert.ok(html.includes("Arabic"));
		assert.ok(html.includes("Bahasa Melayu"));
		assert.ok(html.includes('aria-pressed="true"'), "the active option is pressed");
	});

	it("the draft create carries the chosen language (and omits None)", async () => {
		const withLanguage = fakeFetch({ id: "c_new" });
		await startDraftSession("teach me", withLanguage.f, undefined, undefined, "ar");
		assert.deepEqual(withLanguage.calls[0]!.body, { title: "teach me", language: "ar" });

		const none = fakeFetch({ id: "c_none" });
		await startDraftSession("teach me", none.f, undefined, undefined, null);
		assert.deepEqual(none.calls[0]!.body, { title: "teach me" }, "null = no target language, key omitted");
	});
});

describe("the session chip", () => {
	it("renders the quiet mono chip (EN before the record read)", () => {
		const html = render(React.createElement(SessionLanguageChip, { chatId: "chat-1" }));
		assert.ok(html.includes('data-testid="language-chip"'));
		assert.ok(html.includes(">EN<"));
		assert.ok(html.includes("font-mono"));
		assert.ok(!html.includes("language-menu"), "the menu mounts only while open");
	});

	it("writes the language ONCE, alongside the stored model/thinking (replace-whole)", async () => {
		const { f, calls } = fakeFetch({ settings: { language: "ar" } });
		const stored = await saveSessionLanguage(f, "chat-1", "ar", {
			model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" },
			thinkingLevel: "high",
		});
		assert.deepEqual(stored, { language: "ar" });
		assert.equal(calls.length, 1, "one settings write");
		assert.equal(calls[0]!.url, "/api/chats/chat-1/settings");
		assert.equal(calls[0]!.method, "PUT");
		assert.deepEqual(calls[0]!.body, {
			model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" },
			thinkingLevel: "high",
			language: "ar",
		});
	});

	it("a rejected write returns null (the chip keeps its state)", async () => {
		const { f } = fakeFetch({ error: "nope" }, false);
		assert.equal(await saveSessionLanguage(f, "chat-1", "ms"), null);
	});
});

describe("the course action", () => {
	it("creates a chat with the course's language stamped", async () => {
		const { f, calls } = fakeFetch({ id: "chat-9" });
		const target = await startCourseSession(course(), f);
		assert.equal(target, "/chat/chat-9");
		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.url, "/api/chats");
		assert.deepEqual(calls[0]!.body, {
			title: "LQAD 2002 — Arabic Reading",
			language: "ar",
		});
	});

	it("omits the language when the course has none, and fails honestly", async () => {
		const none = fakeFetch({ id: "chat-10" });
		await startCourseSession(course({ language: null }), none.f);
		assert.deepEqual(none.calls[0]!.body, { title: "LQAD 2002 — Arabic Reading" });

		const failing = fakeFetch({ error: "no" }, false);
		assert.equal(await startCourseSession(course(), failing.f), null);
	});

	it("the button renders in the course header only when there is a language", () => {
		const withLanguage = render(
			React.createElement(CoursePage, { course: course(), term: null, onStartSession: () => {} }),
		);
		assert.ok(withLanguage.includes('data-testid="start-course-session"'));
		assert.ok(withLanguage.includes("Start a session in this language"));

		const without = render(
			React.createElement(CoursePage, {
				course: course({ language: null }),
				term: null,
				onStartSession: () => {},
			}),
		);
		assert.ok(!without.includes('data-testid="start-course-session"'));
	});

	it("the header keeps the course language selector from 23", () => {
		const html = render(
			React.createElement(CoursePage, { course: course(), term, onLanguageChange: () => {} }),
		);
		assert.ok(html.includes('data-testid="course-language"'));
	});
});
