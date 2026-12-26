/**
 * GOOGLE SERVICE-ACCOUNT AUTH + THE WAFFLE CALENDAR (segment 12.1,
 * design §5.3, §9.1).
 *
 * The app is not an OAuth client. It holds ONE Google service-account JSON
 * key (a path the owner provides), signs an RS256 JWT locally with `jose`,
 * exchanges it at Google's token endpoint, and manages ONE secondary
 * calendar named "Waffle" that it shares to the owner's Gmail as owner.
 *
 * WHAT IS PERSISTED: `gcal_state.calendar_id` (design §7.2), the key's
 * PATH in `sync_state` (so the host reconnects after a restart without the
 * owner re-entering it), and the settings mirror `waffle.calendarId`. The
 * key MATERIAL never leaves the file the owner points at; it is never
 * written here, never logged, and never returned in an error.
 *
 * FAILURE IS A STATE, NOT A THROW (brief 12.1): a malformed key, a missing
 * file, a rejected token or an unreachable Google all resolve to
 * `{ status: "error", error: <short> }`. `connectServiceAccount` never
 * rejects to the route, and the error text is a fixed sentence — it can
 * never echo the file's contents.
 *
 * DISCONNECT (brief 12.1) clears the cached access token and the stored key
 * path, and flips the state to disconnected. The calendar id and the
 * `gcal_events` mirror rows stay: reconnecting finds the same calendar and
 * the sync token still describes it.
 */

import fs from "node:fs";
import path from "node:path";
import { importPKCS8, SignJWT } from "jose";
import { resolveWaffle } from "../../../core/settings.ts";
import { readSettings, writeSettings } from "../../../store/settings.ts";
import { waffleDb } from "../db.ts";
import { WAFFLE_TIME_ZONE } from "../entries.ts";
import {
	cacheAccessToken,
	cachedAccessToken,
	clearAccessToken,
	fetchAccessToken,
	gcalCall,
	gcalEndpoints,
	GCAL_SCOPE,
	type GcalAclRule,
	type GcalCalendarList,
	type GcalCallOptions,
	type GcalReply,
} from "./client.ts";

export type GcalStatus = "disconnected" | "connected" | "error";

/** The state the Settings section and the status route read (brief 12.1). */
export interface GcalState {
	status: GcalStatus;
	calendarId: string | null;
	error: string | null;
}

/** One row of `gcal_state` (always id = 1), camelCased. */
export interface GcalStateRow {
	calendarId: string | null;
	syncToken: string | null;
	lastFullSyncAt: string | null;
	lastPollAt: string | null;
	status: GcalStatus;
	error: string | null;
}

const GCAL_STATE_ID = 1;
/** `sync_state` key holding the service-account key FILE PATH (not the key). */
const KEY_PATH_STATE_KEY = "gcal_key_path";

/** The service-account key fields this segment uses. */
interface ServiceAccountKey {
	clientEmail: string;
	privateKey: string;
}

/** A key file that cannot be used. The message is short and fixed. */
export class GcalKeyError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "GcalKeyError";
	}
}

/** No key path is stored: the calendar is disconnected. */
export class GcalNotConnectedError extends Error {
	constructor() {
		super("Google Calendar is not connected");
		this.name = "GcalNotConnectedError";
	}
}

// ---------------------------------------------------------------------------
// gcal_state / sync_state
// ---------------------------------------------------------------------------

function ensureStateRow(): void {
	waffleDb().prepare("INSERT OR IGNORE INTO gcal_state (id, status) VALUES (?, 'disconnected')").run(GCAL_STATE_ID);
}

interface GcalStateRecord {
	calendar_id: string | null;
	sync_token: string | null;
	last_full_sync_at: string | null;
	last_poll_at: string | null;
	status: string;
	error: string | null;
}

function stateRecord(): GcalStateRecord {
	ensureStateRow();
	return waffleDb()
		.prepare("SELECT calendar_id, sync_token, last_full_sync_at, last_poll_at, status, error FROM gcal_state WHERE id = ?")
		.get(GCAL_STATE_ID) as unknown as GcalStateRecord;
}

function statusOf(raw: string): GcalStatus {
	return raw === "connected" || raw === "error" ? raw : "disconnected";
}

export function readGcalStateRow(): GcalStateRow {
	const row = stateRecord();
	return {
		calendarId: row.calendar_id,
		syncToken: row.sync_token,
		lastFullSyncAt: row.last_full_sync_at,
		lastPollAt: row.last_poll_at,
		status: statusOf(row.status),
		error: row.error,
	};
}

/** Patch the single state row. The caller owns the transaction boundary. */
export function updateGcalState(patch: Partial<GcalStateRow>): void {
	ensureStateRow();
	const columns: Record<string, string | null> = {};
	if (patch.calendarId !== undefined) columns.calendar_id = patch.calendarId;
	if (patch.syncToken !== undefined) columns.sync_token = patch.syncToken;
	if (patch.lastFullSyncAt !== undefined) columns.last_full_sync_at = patch.lastFullSyncAt;
	if (patch.lastPollAt !== undefined) columns.last_poll_at = patch.lastPollAt;
	if (patch.status !== undefined) columns.status = patch.status;
	if (patch.error !== undefined) columns.error = patch.error;
	const entries = Object.entries(columns);
	if (entries.length === 0) return;
	const assignments = entries.map(([column]) => `${column} = ?`).join(", ");
	waffleDb()
		.prepare(`UPDATE gcal_state SET ${assignments} WHERE id = ?`)
		.run(...entries.map(([, value]) => value), GCAL_STATE_ID);
}

export function readSyncStateValue(key: string): string | null {
	const row = waffleDb().prepare("SELECT value FROM sync_state WHERE key = ?").get(key) as
		| { value: string }
		| undefined;
	return row?.value ?? null;
}

/** Upsert (or with `null`, delete) one sync_state entry. */
export function writeSyncStateValue(key: string, value: string | null): void {
	if (value === null) {
		waffleDb().prepare("DELETE FROM sync_state WHERE key = ?").run(key);
		return;
	}
	waffleDb()
		.prepare(
			"INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
		)
		.run(key, value);
}

export function gcalState(): GcalState {
	const row = readGcalStateRow();
	return { status: row.status, calendarId: row.calendarId, error: row.error };
}

/** The status payload the Settings section renders (brief 12.5). */
export interface GcalStatusReport extends GcalState {
	lastPollAt: string | null;
	calendarName: string | null;
	mirrorReminders: boolean;
	/** Prefill for the connect form; the settings record already exposes it. */
	ownerEmail: string | null;
}

export function gcalStatusReport(): GcalStatusReport {
	const row = readGcalStateRow();
	const waffle = resolveWaffle(readSettings());
	return {
		status: row.status,
		calendarId: row.calendarId,
		error: row.error,
		lastPollAt: row.lastPollAt,
		calendarName: row.calendarId === null ? null : "Waffle",
		mirrorReminders: waffle.mirrorRemindersToGcal,
		ownerEmail: waffle.gcalOwnerEmail,
	};
}

// ---------------------------------------------------------------------------
// The key, the assertion, the token
// ---------------------------------------------------------------------------

/** Read + validate the key file. The error NEVER contains the file's text. */
function loadServiceAccountKey(keyPath: string): ServiceAccountKey {
	const resolved = path.resolve(keyPath);
	let text: string;
	try {
		text = fs.readFileSync(resolved, "utf-8");
	} catch {
		throw new GcalKeyError("service account key file not found");
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new GcalKeyError("service account key is not valid JSON");
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new GcalKeyError("service account key is not a JSON object");
	}
	const record = parsed as Record<string, unknown>;
	const clientEmail = record.client_email;
	const privateKey = record.private_key;
	if (typeof clientEmail !== "string" || !clientEmail.includes("@")) {
		throw new GcalKeyError("service account key has no client_email");
	}
	if (typeof privateKey !== "string" || !privateKey.includes("PRIVATE KEY")) {
		throw new GcalKeyError("service account key has no private_key");
	}
	return { clientEmail, privateKey };
}

async function signAssertion(key: ServiceAccountKey, audience: string): Promise<string> {
	let privateKey: Awaited<ReturnType<typeof importPKCS8>>;
	try {
		privateKey = await importPKCS8(key.privateKey, "RS256");
	} catch {
		throw new GcalKeyError("service account private key is not a valid RS256 key");
	}
	return new SignJWT({ scope: GCAL_SCOPE })
		.setProtectedHeader({ alg: "RS256", typ: "JWT" })
		.setIssuer(key.clientEmail)
		.setAudience(audience)
		.setIssuedAt()
		.setExpirationTime("1h")
		.sign(privateKey);
}

/** Exchange one assertion for an access token and cache it. */
async function requestAccessToken(key: ServiceAccountKey): Promise<string> {
	const endpoints = gcalEndpoints();
	const assertion = await signAssertion(key, endpoints.tokenUrl);
	const reply = await fetchAccessToken(endpoints.tokenUrl, assertion);
	const token = reply.data?.access_token;
	if (reply.status < 200 || reply.status >= 300 || typeof token !== "string" || token === "") {
		throw new GcalHttpStatusError(reply.status, "google rejected the service-account assertion");
	}
	const expiresIn = typeof reply.data?.expires_in === "number" ? reply.data.expires_in : 3600;
	cacheAccessToken(token, expiresIn);
	return token;
}

/** A Google answer this module turns into a state instead of a throw. */
class GcalHttpStatusError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.name = "GcalHttpStatusError";
		this.status = status;
	}
}

/**
 * The access token for the stored key path, or a typed not-connected error.
 * Cached until 60 s before expiry; `force` re-signs (a 401 retry).
 */
export async function ensureAccessToken(force = false): Promise<string> {
	if (!force) {
		const cached = cachedAccessToken();
		if (cached) return cached.accessToken;
	}
	const keyPath = readSyncStateValue(KEY_PATH_STATE_KEY);
	if (keyPath === null) throw new GcalNotConnectedError();
	const key = loadServiceAccountKey(keyPath);
	return requestAccessToken(key);
}

/**
 * An authorized Calendar API call with one 401 retry (a rotated or expired
 * token). Everything else is returned to the caller.
 */
export async function gcalAuthed<T = unknown>(
	method: string,
	route: string,
	options: Omit<GcalCallOptions, "token"> = {},
): Promise<GcalReply<T>> {
	let token = await ensureAccessToken();
	let reply = await gcalCall<T>(method, route, { ...options, token });
	if (reply.status === 401) {
		clearAccessToken();
		token = await ensureAccessToken(true);
		reply = await gcalCall<T>(method, route, { ...options, token });
	}
	return reply;
}

// ---------------------------------------------------------------------------
// The calendar
// ---------------------------------------------------------------------------

function encoded(calendarId: string): string {
	return encodeURIComponent(calendarId);
}

async function findOrCreateCalendar(token: string): Promise<string> {
	const known = readGcalStateRow().calendarId;
	if (known !== null) {
		const reply = await gcalCall("GET", `/calendars/${encoded(known)}`, { token });
		if (reply.status === 200) return known;
	}

	let pageToken: string | undefined;
	for (let page = 0; page < 5; page += 1) {
		const reply = await gcalCall<GcalCalendarList>("GET", "/users/me/calendarList", {
			token,
			...(pageToken ? { query: { pageToken } } : {}),
		});
		if (reply.status < 200 || reply.status >= 300) {
			throw new GcalHttpStatusError(reply.status, "google calendar list failed");
		}
		const found = reply.data?.items?.find((calendar) => calendar.summary === "Waffle");
		if (found) return found.id;
		pageToken = reply.data?.nextPageToken;
		if (!pageToken) break;
	}

	const created = await gcalCall<{ id?: string }>("POST", "/calendars", {
		token,
		body: { summary: "Waffle", timeZone: WAFFLE_TIME_ZONE },
	});
	if (created.status < 200 || created.status >= 300 || !created.data?.id) {
		throw new GcalHttpStatusError(created.status, "google calendar insert failed");
	}
	return created.data.id;
}

/**
 * Share the calendar to the owner's Gmail as owner (design §9.1). Without a
 * stored owner email the ACL step is skipped — the calendar still exists and
 * the connection still works; the Settings section collects the address so
 * the next connect can share it.
 */
async function shareWithOwner(token: string, calendarId: string): Promise<void> {
	const ownerEmail = resolveWaffle(readSettings()).gcalOwnerEmail;
	if (ownerEmail === null || ownerEmail === "") return;
	const reply = await gcalCall<GcalAclRule>("POST", `/calendars/${encoded(calendarId)}/acl`, {
		token,
		body: { role: "owner", scope: { type: "user", value: ownerEmail } },
	});
	// 409 means the rule is already there — reconnect is idempotent.
	if (reply.status === 200 || reply.status === 409) return;
	throw new GcalHttpStatusError(reply.status, "could not share the Waffle calendar with the owner");
}

/** Mirror the calendar id into the settings record (design §7.5). */
function mirrorCalendarIdToSettings(calendarId: string): void {
	try {
		const record = readSettings();
		writeSettings({ ...(record ?? {}), waffle: { ...(record?.waffle ?? {}), calendarId } });
	} catch (error) {
		// A settings write is a mirror, never the source of truth: the connect
		// itself already succeeded and gcal_state holds the id.
		console.error("[waffle gcal] settings calendarId write failed:", error instanceof Error ? error.name : "error");
	}
}

/** A fixed, non-secret error line for gcal_state.error. */
function describeGcalError(error: unknown): string {
	if (error instanceof GcalKeyError) return error.message;
	if (error instanceof GcalNotConnectedError) return error.message;
	if (error instanceof GcalHttpStatusError) {
		return error.status === 0 ? "Google Calendar is unreachable" : `${error.message} (HTTP ${error.status})`;
	}
	return "Google Calendar connection failed";
}

/**
 * Connect (or reconnect) with a service-account key file. Never rejects:
 * every failure becomes `{ status: "error", error }`. Reconnecting reuses
 * the calendar already recorded in `gcal_state`.
 */
export async function connectServiceAccount(keyPath: string): Promise<GcalState> {
	try {
		const key = loadServiceAccountKey(keyPath);
		const token = await requestAccessToken(key);
		const calendarId = await findOrCreateCalendar(token);
		await shareWithOwner(token, calendarId);
		writeSyncStateValue(KEY_PATH_STATE_KEY, path.resolve(keyPath));
		updateGcalState({ calendarId, status: "connected", error: null });
		mirrorCalendarIdToSettings(calendarId);
		return gcalState();
	} catch (error) {
		updateGcalState({ status: "error", error: describeGcalError(error) });
		return gcalState();
	}
}

/**
 * Drop the credentials, keep the calendar. The stored mirror rows and the
 * sync token stay so reconnecting resumes the same calendar.
 */
export function disconnectGcal(): void {
	clearAccessToken();
	writeSyncStateValue(KEY_PATH_STATE_KEY, null);
	updateGcalState({ status: "disconnected", error: null });
}
