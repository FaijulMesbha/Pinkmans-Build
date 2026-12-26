/**
 * Segment 24 · task 24.1 — a session's teaching language.
 *
 * `ChatSettings.language` (language addendum L7): the record field, the
 * draft route's optional `language`, and the per-chat settings route's
 * validation. The round trip is the point: save `ar`, reload the record,
 * assert it persists; an explicit `null` clears it; an absent key (the
 * model picker's replace-whole write) keeps it.
 *
 * The route pins drive the actual framework-free handlers under an
 * isolated LH_DATA_DIR — the seam must be set BEFORE the first import that
 * transitively loads config.ts, so every app-module import is dynamic
 * (the chat-birth-stamp discipline).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-language-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { POST } = await import("../app/api/chats/route.ts");
const { PUT } = await import("../app/api/chats/[id]/settings/route.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { parseSettingsBody } = await import("../src/server/settings-body.ts");
const { isChatLanguage } = await import("../src/core/contracts/chat.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function createRequest(body: unknown): Promise<Response> {
	return POST(
		new Request("http://test/api/chats", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
	);
}

function putSettings(id: string, body: unknown): Promise<Response> {
	return PUT(
		new Request(`http://test/api/chats/${id}/settings`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
		{ params: Promise.resolve({ id }) },
	);
}

describe("ChatSettings.language — the contract", () => {
	it("the guard accepts exactly ar/ms/en and rejects everything else", () => {
		for (const code of ["ar", "ms", "en"]) assert.equal(isChatLanguage(code), true);
		for (const bad of ["AR", "arabic", "msa", "", null, undefined, 1, {}]) {
			assert.equal(isChatLanguage(bad), false, `${String(bad)} is not a chat language`);
		}
	});

	it("parseSettingsBody accepts language alongside model/thinking; unknown is a 400", () => {
		const ok = parseSettingsBody({ language: "ar" });
		assert.ok(ok.ok);
		assert.deepEqual(ok.settings, { language: "ar" });
		const cleared = parseSettingsBody({ language: null });
		assert.ok(cleared.ok);
		assert.deepEqual(cleared.settings, { language: null });
		const absent = parseSettingsBody({});
		assert.ok(absent.ok);
		assert.equal("language" in absent.settings, false, "absent stays absent (the route keeps the stored value)");
		const bad = parseSettingsBody({ language: "arabic" });
		assert.equal(bad.ok, false);
		if (!bad.ok) assert.match(bad.error, /language must be "ar", "ms", "en" or null/);
	});

	it("round-trips through the store: save ar, reload, assert; null clears", async () => {
		const chat = chatStore.createChat("Language round trip");
		chatStore.saveSettings(chat.id, { language: "ar" });
		assert.equal(chatStore.getChat(chat.id)?.settings?.language, "ar");
		assert.equal(chatStore.getChat(chat.id)?.settings?.language, "ar", "reload from disk, not the in-memory twin");
		chatStore.saveSettings(chat.id, { language: null });
		assert.equal(chatStore.getChat(chat.id)?.settings?.language, null);
	});
});

describe("POST /api/chats — the optional language", () => {
	it("stamps the language on the newborn record", async () => {
		const res = await createRequest({ title: "Teach me Arabic", language: "ar" });
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };
		assert.equal(chatStore.getChat(id)?.settings?.language, "ar");
	});

	it("accepts null (explicitly none); an absent key defaults NEW sessions to Arabic", async () => {
		const explicit = await createRequest({ title: "no target", language: null });
		const explicitId = ((await explicit.json()) as { id: string }).id;
		assert.equal(chatStore.getChat(explicitId)?.settings?.language, null);

		const absent = await createRequest({ title: "plain session" });
		const absentId = ((await absent.json()) as { id: string }).id;
		assert.equal(chatStore.getChat(absentId)?.settings?.language, "ar", "new sessions default to Arabic (owner, 2026-12-26)");
	});

	it("rejects an unknown language with a 400 (never a silent English session)", async () => {
		const res = await createRequest({ title: "bad language", language: "arabic" });
		assert.equal(res.status, 400);
	});
});

describe("PUT /api/chats/[id]/settings — language alongside model/thinking", () => {
	it("saves a language and reloads it", async () => {
		const created = await createRequest({ title: "settings language" });
		const { id } = (await created.json()) as { id: string };
		const res = await putSettings(id, { language: "ms" });
		assert.equal(res.status, 200);
		const body = (await res.json()) as { settings: { language?: unknown } };
		assert.equal(body.settings.language, "ms");
		assert.equal(chatStore.getChat(id)?.settings?.language, "ms");
	});

	it("an absent language keeps the stored one (the model picker's replace-whole write)", async () => {
		const created = await createRequest({ title: "keep language", language: "ar" });
		const { id } = (await created.json()) as { id: string };
		const res = await putSettings(id, { thinkingLevel: "high" });
		assert.equal(res.status, 200);
		const saved = chatStore.getChat(id)?.settings;
		assert.equal(saved?.thinkingLevel, "high");
		assert.equal(saved?.language, "ar", "a model/thinking write must not wipe the teaching language");
	});

	it("an explicit null clears it", async () => {
		const created = await createRequest({ title: "clear language", language: "ar" });
		const { id } = (await created.json()) as { id: string };
		const res = await putSettings(id, { language: null });
		assert.equal(res.status, 200);
		assert.equal(chatStore.getChat(id)?.settings?.language, null);
	});

	it("an unknown language is a 400 and writes nothing", async () => {
		const created = await createRequest({ title: "bad settings language", language: "ar" });
		const { id } = (await created.json()) as { id: string };
		const res = await putSettings(id, { language: "msa" });
		assert.equal(res.status, 400);
		assert.equal(chatStore.getChat(id)?.settings?.language, "ar", "the rejected write changed nothing");
	});
});
