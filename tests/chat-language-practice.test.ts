/**
 * Segment 24 · task 24.4 — practice/quiz in the target language.
 *
 * The practice prompt already demands production from the learner; with a
 * session language set, the directive rides the SAME runtime composition
 * as teaching (the base practice prompt stays language-neutral). This pin
 * drives a scripted practice turn through the real composition root and
 * asserts the agent the turn actually builds carries the Arabic directive —
 * i.e. the next turn obeys the setting, not just a unit-level call.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import type { AgentBuildOptions } from "../src/agent/teacher-agent.ts";
import type { PiEngine } from "../src/agent/models.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-language-practice-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
const { languageDirective } = await import("../src/core/waffle/language.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { composeInstructions } = await import("../src/agent/teacher-agent.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

const POSE = {
	statement: "اقرأ الجملة ثم أعرب الكلمة الأولى.",
	mode: "recall",
	target: ["group-order"],
	modelSolution: "الكلمة الأولى فاعل مرفوع وعلامة رفعه الضمة.",
} as const;

describe("practice composed prompt", () => {
	it("contains the directive when a language is set, and stays neutral otherwise", () => {
		const faux = createFauxCore({});
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		const withLanguage = createPracticeAgent({} as never, {
			engine,
			tools: {},
			language: "ar",
		});
		assert.ok(withLanguage.state.systemPrompt.startsWith(composeInstructions("practice")));
		assert.ok(withLanguage.state.systemPrompt.endsWith(`\n\n---\n\n${languageDirective("ar")!}`));

		const neutral = createPracticeAgent({} as never, { engine, tools: {} });
		assert.equal(neutral.state.systemPrompt, composeInstructions("practice"));
		assert.ok(!neutral.state.systemPrompt.includes("harakat"));
	});
});

describe("a scripted practice turn", () => {
	it("the agent the handler builds receives a system prompt containing the directive", async () => {
		const chat = chatStore.createChat("Session in Arabic", "practice");
		chatStore.saveSettings(chat.id, {
			model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" },
			language: "ar",
		});

		const faux = createFauxCore({});
		faux.setResponses([
			() => fauxAssistantMessage([fauxToolCall("problem", POSE, { id: "call-p1" })], { stopReason: "toolUse" }),
		]);
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };

		const seen: AgentBuildOptions[] = [];
		const prompts: string[] = [];
		const factory = (opts: AgentBuildOptions) => {
			seen.push(opts);
			// The handler's real practice branch, with the faux engine standing
			// in for the provider — the composition under test is the prompt.
			const agent = createPracticeAgent({ chatId: chat.id, chatStore }, { ...opts, engine });
			prompts.push(agent.state.systemPrompt);
			return agent;
		};

		const req = new Request("http://test/api/chat", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ chatId: chat.id, input: { type: "text", text: "pose me a problem" } }),
		});
		const ack = await handleChatRequest(req, factory);
		assert.equal(ack.status, 200, `expected a 200 ack, got ${ack.status}: ${await ack.clone().text()}`);
		const handle = runningTurn(chat.id);
		if (handle) await new Response(handle.subscribe()).text();

		assert.equal(seen.length, 1, "one agent built for the turn");
		assert.equal(seen[0]!.language, "ar", "the record's language reaches AgentBuildOptions");
		assert.ok(prompts[0]!.includes("conversational Arabic"), "the model's system prompt carries the Arabic directive");
		assert.ok(prompts[0]!.includes("transliteration"));
	});
});
