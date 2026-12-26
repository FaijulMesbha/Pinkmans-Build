/**
 * THE GOOGLE CALENDAR HTTP SEAM (segment 12, design §9).
 *
 * One place that knows the Google REST shapes, the endpoint seam, the token
 * cache and the retry budget. Everything above it (auth.ts, sync.ts) is
 * policy; this file is transport. `fetch` is used directly — the `googleapis`
 * package is deliberately NOT a dependency (brief 12.1).
 *
 * ENDPOINT SEAM: production talks to Google. Tests point `apiBase` /
 * `tokenUrl` at a loopback stub (`setGcalEndpointsForTest`) — never at the
 * real service, exactly like the remote-access proxy tests.
 *
 * RETRY (design §9.4, brief pitfall): 429 and 5xx are retried with
 * exponential backoff, MAX 5 attempts. A network error is retried the same
 * way and then thrown; an HTTP status that survives the retries is RETURNED
 * so the caller can turn it into `gcal_state.error`.
 *
 * TOKEN CACHE lives on globalThis (the db/events discipline: Next compiles
 * each route as its own module entry) and is released 60 s before expiry.
 * The access token is never persisted and never logged.
 */

/** The three Google endpoints this segment talks to. */
export const GCAL_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GCAL_API_BASE = "https://www.googleapis.com/calendar/v3";
/** One service-account assertion, exchangeable at the token URL. */
export const GCAL_JWT_GRANT = "urn:ietf:params:oauth:grant-type:jwt-bearer";
/**
 * The calendar scope. Design §5.3 asked for the minimal `calendar.app.created`,
 * but that scope is not viable: measured against the real API on 2026-11-01, a
 * service account holding only it can `calendars.insert` (200) yet gets
 * `403 insufficient authentication scopes` on both `calendarList.list` and
 * `acl.insert` — so it could create the Waffle calendar but never show it in the
 * owner's Google Calendar. The full calendar scope fixes both; the blast radius
 * stays bounded because this is a dedicated service account that only ever sees
 * calendars it created. Recorded as deviation #29.
 */
export const GCAL_SCOPE = "https://www.googleapis.com/auth/calendar";

export const GCAL_MAX_ATTEMPTS = 5;
const TOKEN_EXPIRY_MARGIN_MS = 60_000;

export interface GcalEndpoints {
	tokenUrl: string;
	apiBase: string;
	/** First backoff step in ms (tests set 1 to keep the suite fast). */
	retryBaseMs: number;
}

const DEFAULT_ENDPOINTS: GcalEndpoints = {
	tokenUrl: GCAL_TOKEN_URL,
	apiBase: GCAL_API_BASE,
	retryBaseMs: 250,
};

export interface CachedToken {
	accessToken: string;
	/** Epoch ms after which the token must not be used. */
	expiresAt: number;
}

interface GcalGlobal {
	__lhGcalEndpoints?: GcalEndpoints;
	__lhGcalToken?: CachedToken | null;
}

const globals = globalThis as typeof globalThis & GcalGlobal;

export function gcalEndpoints(): GcalEndpoints {
	return globals.__lhGcalEndpoints ?? DEFAULT_ENDPOINTS;
}

/** Tests only: point the client at the loopback stub; `null` restores Google. */
export function setGcalEndpointsForTest(next: Partial<GcalEndpoints> | null): void {
	globals.__lhGcalEndpoints = next === null ? undefined : { ...DEFAULT_ENDPOINTS, ...next };
}

/** The cached token, or null when absent or within 60 s of expiry. */
export function cachedAccessToken(now: number = Date.now()): CachedToken | null {
	const token = globals.__lhGcalToken;
	if (!token) return null;
	if (token.expiresAt - TOKEN_EXPIRY_MARGIN_MS <= now) return null;
	return token;
}

export function cacheAccessToken(accessToken: string, expiresInSeconds: number, now: number = Date.now()): void {
	const lifetime = Number.isFinite(expiresInSeconds) && expiresInSeconds > 0 ? expiresInSeconds : 3600;
	globals.__lhGcalToken = { accessToken, expiresAt: now + lifetime * 1000 };
}

export function clearAccessToken(): void {
	globals.__lhGcalToken = null;
}

/** A non-2xx Google answer, already stripped of request material. */
export class GcalHttpError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.name = "GcalHttpError";
		this.status = status;
	}
}

// ---------------------------------------------------------------------------
// Google REST shapes (only the fields this segment reads or writes)
// ---------------------------------------------------------------------------

export interface GcalEventDateTime {
	date?: string;
	dateTime?: string;
	timeZone?: string;
}

export interface GcalEventReminders {
	useDefault?: boolean;
	overrides?: { method: string; minutes: number }[];
}

export interface GcalEvent {
	kind?: string;
	id: string;
	etag?: string;
	status?: string;
	updated?: string;
	summary?: string;
	description?: string;
	start?: GcalEventDateTime;
	end?: GcalEventDateTime;
	recurrence?: string[];
	colorId?: string;
	extendedProperties?: { private?: Record<string, string> };
	reminders?: GcalEventReminders;
	originalStartTime?: GcalEventDateTime;
	recurringEventId?: string;
}

export interface GcalEventList {
	items?: GcalEvent[];
	nextPageToken?: string;
	nextSyncToken?: string;
}

export interface GcalCalendar {
	id: string;
	summary: string;
	timeZone?: string;
}

export interface GcalCalendarList {
	items?: GcalCalendar[];
	nextPageToken?: string;
}

export interface GcalAclRule {
	id?: string;
	role: string;
	scope: { type: string; value: string };
}

export interface GcalTokenResponse {
	access_token?: string;
	expires_in?: number;
	token_type?: string;
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

export interface GcalCallOptions {
	token?: string;
	body?: unknown;
	/** Query string values; null/undefined entries are dropped. */
	query?: Record<string, string | number | boolean | null | undefined>;
	headers?: Record<string, string>;
}

export interface GcalReply<T> {
	status: number;
	data: T | null;
	headers: Headers;
}

function buildUrl(base: string, path: string, query: GcalCallOptions["query"]): string {
	const url = new URL(`${base}${path}`);
	for (const [key, value] of Object.entries(query ?? {})) {
		if (value !== null && value !== undefined) url.searchParams.set(key, String(value));
	}
	return url.toString();
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryable(status: number): boolean {
	return status === 429 || status >= 500;
}

/**
 * One fetch with the segment's retry budget. 429/5xx (and network throws)
 * are retried up to MAX 5 attempts with exponential backoff; the last
 * RESPONSE is returned, a last network failure throws.
 */
export async function fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
	let lastError: unknown = null;
	for (let attempt = 1; attempt <= GCAL_MAX_ATTEMPTS; attempt += 1) {
		try {
			const response = await fetch(url, init);
			if (!retryable(response.status) || attempt === GCAL_MAX_ATTEMPTS) return response;
			await response.arrayBuffer().catch(() => undefined);
		} catch (error) {
			lastError = error;
			if (attempt === GCAL_MAX_ATTEMPTS) break;
		}
		await sleep(gcalEndpoints().retryBaseMs * 2 ** (attempt - 1));
	}
	throw new GcalHttpError(0, `google calendar unreachable (${describeNetworkError(lastError)})`);
}

/** Never surface a raw network message: it can echo a URL or a socket path. */
function describeNetworkError(error: unknown): string {
	if (error instanceof Error && /abort/i.test(error.name)) return "aborted";
	return "network error";
}

/**
 * Call one Calendar API method. HTTP statuses come back in the reply (the
 * caller decides what a 404/410 means); only an exhausted network retry
 * throws. The response body is parsed as JSON when present.
 */
export async function gcalCall<T = unknown>(
	method: string,
	path: string,
	options: GcalCallOptions = {},
): Promise<GcalReply<T>> {
	const headers: Record<string, string> = {
		accept: "application/json",
		...(options.headers ?? {}),
	};
	if (options.token) headers.authorization = `Bearer ${options.token}`;
	if (options.body !== undefined) headers["content-type"] = "application/json; charset=utf-8";
	const response = await fetchWithRetry(buildUrl(gcalEndpoints().apiBase, path, options.query), {
		method,
		headers,
		...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
	});
	let data: T | null = null;
	if (response.status !== 204) {
		const text = await response.text();
		if (text !== "") {
			try {
				data = JSON.parse(text) as T;
			} catch {
				data = null;
			}
		}
	}
	return { status: response.status, data, headers: response.headers };
}

/** The token exchange's HTTP leg (same retry budget, form-encoded body). */
export async function fetchAccessToken(
	url: string,
	assertion: string,
): Promise<GcalReply<GcalTokenResponse>> {
	const response = await fetchWithRetry(url, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
		body: new URLSearchParams({ grant_type: GCAL_JWT_GRANT, assertion }).toString(),
	});
	let data: GcalTokenResponse | null = null;
	const text = await response.text();
	if (text !== "") {
		try {
			data = JSON.parse(text) as GcalTokenResponse;
		} catch {
			data = null;
		}
	}
	return { status: response.status, data, headers: response.headers };
}
