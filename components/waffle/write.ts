/**
 * ONE write path for the Waffle surfaces.
 *
 * The bug this replaces: every surface minted its own `crypto.randomUUID()`
 * key and wrapped the write in `try { … } catch { /* offline *\/ }`. On a
 * device that loads the host over plain `http://<tailnet-ip>:3081`,
 * `randomUUID` does not exist (secure-context only), so the key threw BEFORE
 * `fetch` and the empty catch turned Save / Complete / Duplicate / Add
 * reminder into silent no-ops — the buttons looked live and did nothing.
 *
 * Two laws here:
 *  1. the key never throws (see `newWriteKey`);
 *  2. a failure is RETURNED, never swallowed — the caller shows `message`.
 */

import { newWriteKey } from "@/lib/outbox";

export type WriteResult =
	| { ok: true; status: number; body: unknown }
	| { ok: false; status: number | null; message: string };

/** The one sentence a network failure earns; nothing was written. */
export const UNREACHABLE_MESSAGE = "Could not reach the store — nothing was saved.";

function messageOf(body: unknown): string | null {
	if (typeof body !== "object" || body === null) return null;
	const record = body as Record<string, unknown>;
	for (const key of ["error", "message"] as const) {
		const value = record[key];
		if (typeof value === "string" && value.trim() !== "") return value.trim();
	}
	return null;
}

async function readBody(response: Response): Promise<unknown> {
	const text = await response.text().catch(() => "");
	if (text === "") return null;
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return text;
	}
}

/**
 * POST/PATCH/DELETE one route and report the outcome. A `POST` always
 * carries a fresh idempotency key unless the caller says otherwise.
 */
export async function sendWrite(
	path: string,
	options: { method?: "POST" | "PATCH" | "DELETE"; body?: unknown; idempotent?: boolean } = {},
): Promise<WriteResult> {
	const method = options.method ?? "POST";
	const headers: Record<string, string> = {};
	const init: RequestInit = { method, cache: "no-store" };
	if (options.body !== undefined) {
		headers["content-type"] = "application/json";
		init.body = JSON.stringify(options.body);
	}
	if (method === "POST" && options.idempotent !== false) headers["Idempotency-Key"] = newWriteKey();
	init.headers = headers;

	try {
		const response = await fetch(path, init);
		const body = await readBody(response);
		if (!response.ok) {
			return {
				ok: false,
				status: response.status,
				message: messageOf(body) ?? `The store refused the write (HTTP ${response.status}).`,
			};
		}
		return { ok: true, status: response.status, body };
	} catch {
		return { ok: false, status: null, message: UNREACHABLE_MESSAGE };
	}
}
