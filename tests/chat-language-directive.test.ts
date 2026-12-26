/**
 * Segment 24 · task 24.2 — the runtime language directive.
 *
 * Addendum L7: the base prompts stay language-neutral; the directive is
 * composed at runtime and appended AFTER the composed base/agent/shared
 * segments so it wins over generic voice rules. `null`/`"en"` append
 * nothing (the prompt is byte-identical to today's), `"ar"` demands
 * spoken/dialect teaching with transliteration, `"ms"` names Bahasa Melayu.
 *
 * Hermetic: the seam is set before any config-loading import (the prompt
 * driver reads config paths through the override store).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-language-prompt-"));
process.env.LH_DATA_DIR = TMP_DATA;

import { createFauxCore } from "@earendil-works/pi-ai";
const { languageDirective } = await import("../src/core/waffle/language.ts");
const { composeInstructions, createPracticeAgent, createTeacherAgent } = await import(
	"../src/agent/teacher-agent.ts"
);
const { CHAT_LANGUAGES } = await import("../src/core/contracts/chat.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function fauxEngine() {
	const faux = createFauxCore({});
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

describe("languageDirective (pure)", () => {
	it("null and English compose nothing", () => {
		assert.equal(languageDirective(null), null);
		assert.equal(languageDirective("en"), null);
	});

	it("Arabic: spoken dialect, transliteration, English explanations, gentle corrections", () => {
		const text = languageDirective("ar");
		assert.ok(text);
		assert.match(text, /Arabic/);
		assert.match(text, /spoken|conversational/);
		assert.match(text, /transliteration/);
		assert.match(text, /Egyptian, Levantine\/Shami, Gulf/);
		assert.match(text, /default to Egyptian/);
		assert.match(text, /keep explanations, corrections, and meta-commentary in English/i);
		assert.match(text, /skip classical grammar/i);
		assert.match(text, /correct gently, then restate/);
	});

	it("Malay: Bahasa Melayu material, English explanations, no forced Arabic script", () => {
		const text = languageDirective("ms");
		assert.ok(text);
		assert.match(text, /Bahasa Melayu/);
		assert.match(text, /never force Arabic or Jawi script/);
		assert.match(text, /keep explanations, corrections, and meta-commentary in English/);
		assert.match(text, /Pose the question in the target language/);
	});

	it("the three languages share one vocabulary (no stray codes)", () => {
		assert.deepEqual([...CHAT_LANGUAGES], ["ar", "ms", "en"]);
	});
});

describe("teacher-agent composition", () => {
	it("appends the Arabic directive after the composed segments (it wins over voice rules)", () => {
		const agent = createTeacherAgent(undefined, { engine: fauxEngine(), language: "ar" });
		const base = composeInstructions("teacher");
		const text = languageDirective("ar")!;
		assert.ok(agent.state.systemPrompt.startsWith(base), "the base composition is untouched");
		assert.ok(
			agent.state.systemPrompt.endsWith(`\n\n---\n\n${text}`),
			"the directive is the trailing segment",
		);
		assert.match(agent.state.systemPrompt, /conversational Arabic/);
		assert.match(agent.state.systemPrompt, /transliteration/);
	});

	it("null/English/absent leaves the prompt byte-identical to the language-neutral base", () => {
		const base = composeInstructions("teacher");
		for (const language of [null, "en", undefined] as const) {
			const agent = createTeacherAgent(undefined, { engine: fauxEngine(), language });
			assert.equal(agent.state.systemPrompt, base, `language=${String(language)} composes no directive`);
			assert.ok(!agent.state.systemPrompt.includes("harakat"));
			assert.ok(!agent.state.systemPrompt.includes("Bahasa Melayu"));
		}
	});

	it("Malay composes the Malay directive", () => {
		const agent = createTeacherAgent(undefined, { engine: fauxEngine(), language: "ms" });
		assert.match(agent.state.systemPrompt, /Bahasa Melayu/);
		assert.ok(!agent.state.systemPrompt.includes("harakat"), "no Arabic drill text in a Malay session");
	});

	it("practice uses the same path (its own composed prompt + the directive)", () => {
		const agent = createPracticeAgent({} as never, {
			engine: fauxEngine(),
			tools: {},
			language: "ar",
		});
		const base = composeInstructions("practice");
		assert.ok(agent.state.systemPrompt.startsWith(base));
		assert.ok(agent.state.systemPrompt.endsWith(`\n\n---\n\n${languageDirective("ar")!}`));
	});
});
