/**
 * DICTATION — the Deepgram streaming "token" the browser opens its
 * WebSocket with. Ladder (2026-11-07, after live debugging of a 502):
 *
 *   1. /v1/auth/grant (a short-lived JWT, the ideal): only keys with
 *      Member+ permission can mint. A plain (often automated/CI) key
 *      gets `Invalid credentials` here while WORKING on /v1/listen.
 *   2. /v1/auth/token (the key's OWN session token — what the console's
 *      "Make it listen" button hands the browser): the browser then
 *      PRESENTS the key as the credential instead of the JWT.
 *
 * Grant wins when it succeeds (the key itself never reaches the
 * renderer); token is the fallback so dictation does not need a second,
 * more privileged key. Both are short-lived server-side mints.
 */
import { keyValue } from "../../keys.ts";

export const DEEPGRAM_GRANT = "https://api.deepgram.com/v1/auth/grant";
export const DEEPGRAM_TOKEN = "https://api.deepgram.com/v1/auth/token";
/** A run can outlast the 30 s default TTL (the token is checked at the
 *  WebSocket handshake only). */
const TTL_SECONDS = 300;

export type DictationToken =
	| { ok: true; token: string; scheme: "bearer" | "token" }
	| { ok: false; status: number; message: string };

/** Deepgram's error text, bounded (never the key — responses carry none). */
async function detail(res: Response): Promise<string> {
	const text = await res.text().catch(() => "");
	try {
		const body = JSON.parse(text) as { err_msg?: string; message?: string };
		return (body.err_msg ?? body.message ?? text).slice(0, 200);
	} catch {
		return text.slice(0, 200);
	}
}

export async function mintDictationToken(
	fetchImpl: typeof fetch = fetch,
	key: string | null | undefined = keyValue("DEEPGRAM_API_KEY"), // null = "no key"
): Promise<DictationToken> {
	if (key === null) {
		return {
			ok: false,
			status: 503,
			message: "No DEEPGRAM_API_KEY — add it to auth.json (desktop) or .env.local (dev).",
		};
	}
	const headers = { Authorization: `Token ${key}`, "Content-Type": "application/json" };
	try {
		const grant = await fetchImpl(DEEPGRAM_GRANT, {
			method: "POST",
			headers,
			body: JSON.stringify({ ttl_seconds: TTL_SECONDS }),
		});
		if (grant.ok) {
			const data = (await grant.json()) as { access_token?: string };
			if (data.access_token) return { ok: true, token: data.access_token, scheme: "bearer" };
		} else if (grant.status >= 500) {
			// A Deepgram outage, not a permission answer — the fallback
			// would fail the same way.
			return { ok: false, status: 502, message: `Deepgram token grant failed (${grant.status}): ${await detail(grant)}` };
		}
		const token = await fetchImpl(DEEPGRAM_TOKEN, { headers });
		if (token.ok) {
			const data = (await token.json()) as { access_token?: string; token?: string };
			const value = data.access_token ?? data.token;
			if (value) return { ok: true, token: value, scheme: "token" };
		}
		const reason = token.ok ? "returned no token" : `(${token.status}) ${await detail(token)}`;
		return {
			ok: false,
			status: 502,
			message: `Deepgram token unavailable — the key must work for transcription and stored token minting: ${reason}`,
		};
	} catch {
		return { ok: false, status: 502, message: "Deepgram unreachable" };
	}
}
