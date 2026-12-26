/**
 * The dictation token route's mint ladder (src/server/waffle/ml/dictation.ts,
 * reached through app/api/stt/token/route.ts) — no network: fetch is stubbed.
 *
 * Live debugging 2026-11-07: a Deepgram key that WORKS for transcription
 * got `Invalid credentials` on /v1/auth/grant, so the route 502'd on every
 * chat page. The ladder falls back to /v1/auth/token (the key's own
 * session token, "token" subprotocol) and only 502s when both fail.
 */
import assert from "node:assert/strict";
import { test, afterEach } from "node:test";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const KEY = "k".repeat(40);
function reply(status: number, body: unknown): Response {
	return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
}

test("grant succeeds — the JWT rides the bearer subprotocol and the key stays server-side", async () => {
	const calls: { url: string; init?: RequestInit }[] = [];
	const { mintDictationToken } = await import("../src/server/waffle/ml/dictation.ts");
	const minted = await mintDictationToken(async (url, init) => {
		calls.push({ url: String(url), init });
		return reply(200, { access_token: "jwt-token" });
	}, KEY);
	assert.deepEqual(minted, { ok: true, token: "jwt-token", scheme: "bearer" });
	assert.equal(calls.length, 1);
	assert.equal(calls[0]!.url, "https://api.deepgram.com/v1/auth/grant");
	assert.equal((calls[0]!.init?.headers as Record<string, string>).Authorization, `Token ${KEY}`);
});

test("grant refused but the key mints a session token — fallback, token subprotocol", async () => {
	const urls: string[] = [];
	const { mintDictationToken } = await import("../src/server/waffle/ml/dictation.ts");
	const minted = await mintDictationToken(async (url) => {
		urls.push(String(url));
		return String(url).endsWith("/auth/grant")
			? reply(400, { err_code: "BAD_REQUEST", err_msg: "Invalid credentials." })
			: reply(200, { access_token: "session-token" });
	}, KEY);
	assert.deepEqual(minted, { ok: true, token: "session-token", scheme: "token" });
	assert.deepEqual(urls, ["https://api.deepgram.com/v1/auth/grant", "https://api.deepgram.com/v1/auth/token"]);
});

test("both refused — 502 names the key requirement, never leaks the key", async () => {
	const { mintDictationToken } = await import("../src/server/waffle/ml/dictation.ts");
	const minted = await mintDictationToken(async (url) =>
		String(url).endsWith("/auth/grant") ? reply(400, { err_msg: "Invalid credentials." }) : reply(401, "Invalid credentials."), KEY);
	assert.equal(minted.ok, false);
	if (minted.ok) return;
	assert.equal(minted.status, 502);
	assert.match(minted.message, /transcription and stored token minting/);
	assert.ok(!minted.message.includes(KEY));
});

test("a Deepgram outage on grant does not try the fallback", async () => {
	let calls = 0;
	const { mintDictationToken } = await import("../src/server/waffle/ml/dictation.ts");
	const minted = await mintDictationToken(async () => { calls++; return reply(503, { err_msg: "down" }); }, KEY);
	assert.equal(minted.ok, false);
	assert.equal(calls, 1);
});

test("no key — the 503 the client turns into the Settings deep-link", async () => {
	const { mintDictationToken } = await import("../src/server/waffle/ml/dictation.ts");
	const minted = await mintDictationToken(async () => assert.fail("no key, no call"), null);
	assert.equal(minted.ok, false);
	if (!minted.ok) assert.equal(minted.status, 503);
});

test("the route returns the mint outcome with the right status", async () => {
	process.env.DEEPGRAM_API_KEY = KEY; // the key seam keyValue reads
	globalThis.fetch = (async (url: string | URL | Request) =>
		String(url).endsWith("/auth/grant") ? reply(400, { err_msg: "Invalid credentials." }) : reply(200, { access_token: "sess" })) as typeof fetch;
	try {
		const { GET } = await import("../app/api/stt/token/route.ts");
		const res = await GET();
		assert.equal(res.status, 200, "a working listen key is not a 502");
		const body = (await res.json()) as { token?: string; scheme?: string; message?: string };
		assert.equal(body.token, "sess");
		assert.equal(body.scheme, "token");
	} finally {
		delete process.env.DEEPGRAM_API_KEY;
	}
});
