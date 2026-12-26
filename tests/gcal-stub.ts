/**
 * A LOOPBACK GOOGLE CALENDAR (segment 12's test double).
 *
 * The segment's tests never call Google: they point the client's endpoint
 * seam (`setGcalEndpointsForTest`) at this in-process HTTP server and drive
 * the real auth/sync code over it. The stub implements exactly the surface
 * the segment uses — token exchange, calendarList / calendars.insert,
 * acl.insert, events insert/patch/delete/list-with-syncToken, pagination,
 * a 410 trigger and the recurring-event instance delete — and keeps a
 * change log so `syncToken` deltas behave like Google's (including
 * `showDeleted=true` tombstones).
 *
 * NOT a test file (no `.test.` in the name): node:test never picks it up.
 */

import * as http from "node:http";
import type { AddressInfo } from "node:net";

export interface StubEventDateTime {
	date?: string;
	dateTime?: string;
	timeZone?: string;
}

export interface StubEvent {
	id: string;
	etag: string;
	updated: string;
	status: "confirmed" | "cancelled";
	summary?: string;
	description?: string;
	start?: StubEventDateTime;
	end?: StubEventDateTime;
	recurrence?: string[];
	colorId?: string;
	extendedProperties?: { private?: Record<string, string> };
	reminders?: { useDefault?: boolean; overrides?: { method: string; minutes: number }[] };
	originalStartTime?: StubEventDateTime;
}

export interface StubRequest {
	method: string;
	path: string;
	query: URLSearchParams;
	headers: http.IncomingHttpHeaders;
	/** Parsed JSON body (or the raw form body for /token). */
	body: Record<string, unknown>;
	rawBody: string;
}

export interface StubCalendar {
	id: string;
	summary: string;
	timeZone: string;
}

export interface StubAclRule {
	calendarId: string;
	role: string;
	scope: { type: string; value: string };
}

export interface GcalStub {
	/** Pass to `setGcalEndpointsForTest({ apiBase: stub.apiBase, … })`. */
	apiBase: string;
	tokenUrl: string;
	requests: StubRequest[];
	calendars: Map<string, StubCalendar>;
	events: Map<string, StubEvent>;
	aclRules: StubAclRule[];
	deletedInstances: { eventId: string; originalStart: string }[];
	/** Every token-exchange assertion received (one per fresh token). */
	assertions: string[];
	/** Simulate a manual Google edit; bumps the change log like Google would. */
	createEvent(input?: Partial<StubEvent>): StubEvent;
	patchEvent(eventId: string, patch: Partial<StubEvent>): StubEvent;
	deleteEvent(eventId: string): StubEvent;
	/** The next `events.list` carrying a syncToken answers 410 Gone once. */
	expireNextSyncToken(): void;
	/** Force `events.list` to page at this size regardless of maxResults. */
	setPageSize(size: number): void;
	/** Move the stub clock forward so later mutations look newer. */
	setClock(iso: string): void;
	setFailures(method: string, status: number, times: number): void;
	/** Delay every events.insert (POST) by this many ms; 0 clears it. */
	setInsertDelay(ms: number): void;
	close(): Promise<void>;
}

interface Change {
	version: number;
	eventId: string;
}

const PREFIX = "/calendar/v3";

function json(res: http.ServerResponse, status: number, body: unknown): void {
	const payload = JSON.stringify(body);
	res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
	res.end(payload);
}

function readBody(req: http.IncomingMessage): Promise<string> {
	return new Promise((resolve) => {
		let body = "";
		req.on("data", (chunk) => (body += chunk));
		req.on("end", () => resolve(body));
	});
}

export async function startGcalStub(): Promise<GcalStub> {
	const requests: StubRequest[] = [];
	const calendars = new Map<string, StubCalendar>();
	const events = new Map<string, StubEvent>();
	const aclRules: StubAclRule[] = [];
	const deletedInstances: { eventId: string; originalStart: string }[] = [];
	const assertions: string[] = [];
	const changes: Change[] = [];
	const failures = new Map<string, { status: number; left: number }>();
	let version = 0;
	let calendarSeq = 0;
	let eventSeq = 0;
	let clock = new Date("2026-11-01T08:00:00.000Z").getTime();
	let expireOnce = false;
	/** Force small pages even when the caller asks for 2500 (pagination test). */
	let pageSize: number | null = null;
	/** Controllable latency on events.insert (overlap/single-flight tests). */
	let insertDelayMs = 0;

	function stamp(): { etag: string; updated: string } {
		clock += 1000;
		return { etag: `"etag-${clock}"`, updated: new Date(clock).toISOString() };
	}

	function recordChange(eventId: string): void {
		version += 1;
		changes.push({ version, eventId });
	}

	function upsertEvent(input: Partial<StubEvent>): StubEvent {
		const id = input.id ?? `evt_${++eventSeq}`;
		const { etag, updated } = stamp();
		const event: StubEvent = {
			id,
			etag,
			updated,
			status: input.status ?? "confirmed",
			...(input.summary === undefined ? {} : { summary: input.summary }),
			...(input.description === undefined ? {} : { description: input.description }),
			...(input.start === undefined ? {} : { start: input.start }),
			...(input.end === undefined ? {} : { end: input.end }),
			...(input.recurrence === undefined ? {} : { recurrence: input.recurrence }),
			...(input.colorId === undefined ? {} : { colorId: input.colorId }),
			...(input.extendedProperties === undefined ? {} : { extendedProperties: input.extendedProperties }),
			...(input.reminders === undefined ? {} : { reminders: input.reminders }),
			...(input.originalStartTime === undefined ? {} : { originalStartTime: input.originalStartTime }),
		};
		events.set(id, event);
		recordChange(id);
		return event;
	}

	const server = http.createServer(async (req, res) => {
		const rawBody = await readBody(req);
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		const entry: StubRequest = {
			method: req.method ?? "GET",
			path: url.pathname,
			query: url.searchParams,
			headers: req.headers,
			body: {},
			rawBody,
		};
		const contentType = req.headers["content-type"] ?? "";
		if (rawBody && contentType.includes("application/json")) {
			try {
				entry.body = JSON.parse(rawBody) as Record<string, unknown>;
			} catch {
				entry.body = {};
			}
		} else if (rawBody) {
			entry.body = Object.fromEntries(new URLSearchParams(rawBody));
		}
		requests.push(entry);

		const injected =
			failures.get(`${entry.method} ${url.pathname}`) ?? failures.get(entry.method);
		if (injected && injected.left > 0) {
			injected.left -= 1;
			json(res, injected.status, { error: { code: injected.status, message: "stub failure" } });
			return;
		}

		// ── token exchange ──────────────────────────────────────────────────
		if (entry.method === "POST" && url.pathname === "/token") {
			const form = entry.body as { grant_type?: string; assertion?: string };
			if (form.grant_type !== "urn:ietf:params:oauth:grant-type:jwt-bearer" || !form.assertion) {
				json(res, 400, { error: "unsupported_grant_type" });
				return;
			}
			assertions.push(form.assertion);
			json(res, 200, { access_token: "stub-access-token", token_type: "Bearer", expires_in: 3600 });
			return;
		}

		if (!url.pathname.startsWith(PREFIX)) {
			json(res, 404, { error: { code: 404, message: `no stub route ${url.pathname}` } });
			return;
		}
		const route = url.pathname.slice(PREFIX.length);
		const parts = route.split("/").filter(Boolean).map(decodeURIComponent);

		// ── calendar list / create / get ────────────────────────────────────
		if (entry.method === "GET" && route === "/users/me/calendarList") {
			json(res, 200, { items: [...calendars.values()] });
			return;
		}
		if (entry.method === "POST" && route === "/calendars") {
			const id = `cal_${++calendarSeq}@group.calendar.google.com`;
			const calendar: StubCalendar = {
				id,
				summary: typeof entry.body.summary === "string" ? entry.body.summary : "",
				timeZone: typeof entry.body.timeZone === "string" ? entry.body.timeZone : "UTC",
			};
			calendars.set(id, calendar);
			json(res, 200, calendar);
			return;
		}
		if (parts[0] === "calendars" && parts[1] && parts.length === 2 && entry.method === "GET") {
			const calendar = calendars.get(parts[1]);
			if (!calendar) {
				json(res, 404, { error: { code: 404, message: "notFound" } });
				return;
			}
			json(res, 200, calendar);
			return;
		}

		// ── acl ─────────────────────────────────────────────────────────────
		if (parts[0] === "calendars" && parts[2] === "acl" && parts.length === 3) {
			const calendarId = parts[1]!;
			if (entry.method !== "POST") {
				json(res, 405, { error: { code: 405, message: "method" } });
				return;
			}
			const scope = entry.body.scope as { type?: string; value?: string } | undefined;
			const rule: StubAclRule = {
				calendarId,
				role: typeof entry.body.role === "string" ? entry.body.role : "",
				scope: { type: scope?.type ?? "", value: scope?.value ?? "" },
			};
			aclRules.push(rule);
			json(res, 200, { id: `acl_${aclRules.length}`, ...rule });
			return;
		}

		// ── events collection ───────────────────────────────────────────────
		if (parts[0] === "calendars" && parts[2] === "events" && parts.length === 3) {
			const calendarId = parts[1]!;
			if (!calendars.has(calendarId)) {
				json(res, 404, { error: { code: 404, message: "notFound" } });
				return;
			}
			if (entry.method === "POST") {
				if (insertDelayMs > 0) {
					await new Promise<void>((resolve) => setTimeout(resolve, insertDelayMs));
				}
				const created = upsertEvent(entry.body as Partial<StubEvent>);
				json(res, 200, created);
				return;
			}
			if (entry.method === "GET") {
				const syncToken = url.searchParams.get("syncToken");
				if (syncToken) {
					if (expireOnce) {
						expireOnce = false;
						json(res, 410, { error: { code: 410, message: "Sync token is no longer valid" } });
						return;
					}
					const since = Number(syncToken.replace(/^sync-/, ""));
					const seen = new Set<string>();
					const items: StubEvent[] = [];
					for (const change of changes) {
						if (change.version <= since || seen.has(change.eventId)) continue;
						seen.add(change.eventId);
						const event = events.get(change.eventId);
						if (!event) continue;
						if (event.status === "cancelled" && url.searchParams.get("showDeleted") !== "true") continue;
						items.push(event);
					}
					json(res, 200, { items, nextSyncToken: `sync-${version}` });
					return;
				}
				const maxResults = pageSize ?? Number(url.searchParams.get("maxResults") ?? "2500");
				const pageToken = Number(url.searchParams.get("pageToken") ?? "0");
				const all = [...events.values()].filter(
					(event) => event.status === "confirmed" || url.searchParams.get("showDeleted") === "true",
				);
				const page = all.slice(pageToken, pageToken + maxResults);
				const nextPageToken = pageToken + maxResults < all.length ? String(pageToken + maxResults) : undefined;
				json(res, 200, {
					items: page,
					...(nextPageToken ? { nextPageToken } : {}),
					nextSyncToken: nextPageToken ? undefined : `sync-${version}`,
				});
				return;
			}
			json(res, 405, { error: { code: 405, message: "method" } });
			return;
		}

		// ── one event / its instances ───────────────────────────────────────
		if (parts[0] === "calendars" && parts[2] === "events" && parts[3]) {
			const eventId = parts[3];
			const event = events.get(eventId);
			if (!event) {
				json(res, 404, { error: { code: 404, message: "notFound" } });
				return;
			}
			if (parts[4] === "instances") {
				const originalStart =
					url.searchParams.get("originalStart") ??
					event.start?.dateTime ??
					event.start?.date;
				const matches =
					event.recurrence?.length &&
					(originalStart === event.start?.dateTime || originalStart === event.start?.date);
				json(res, 200, {
					items: matches
						? [
								{
									id: eventId,
									status: "confirmed",
									originalStartTime: originalStart?.includes("T")
										? { dateTime: originalStart }
										: { date: originalStart },
									start: event.start,
									end: event.end,
								},
							]
						: [],
				});
				return;
			}
			if (entry.method === "PATCH") {
				const patch = entry.body as Partial<StubEvent>;
				const { etag, updated } = stamp();
				Object.assign(event, patch, { etag, updated, id: eventId });
				recordChange(eventId);
				json(res, 200, event);
				return;
			}
			if (entry.method === "DELETE") {
				const originalStart = url.searchParams.get("originalStart");
				if (originalStart) {
					deletedInstances.push({ eventId, originalStart });
					res.writeHead(204);
					res.end();
					return;
				}
				const { etag, updated } = stamp();
				event.status = "cancelled";
				event.etag = etag;
				event.updated = updated;
				recordChange(eventId);
				res.writeHead(204);
				res.end();
				return;
			}
			if (entry.method === "GET") {
				json(res, 200, event);
				return;
			}
		}

		json(res, 404, { error: { code: 404, message: `no stub route ${entry.method} ${url.pathname}` } });
	});

	// Unref: a forgotten stub must never keep a test process alive.
	server.unref();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as AddressInfo).port;

	return {
		apiBase: `http://127.0.0.1:${port}${PREFIX}`,
		tokenUrl: `http://127.0.0.1:${port}/token`,
		requests,
		calendars,
		events,
		aclRules,
		deletedInstances,
		assertions,
		createEvent: (input = {}) => upsertEvent(input),
		patchEvent: (eventId, patch) => {
			const event = events.get(eventId);
			if (!event) throw new Error(`stub: no event ${eventId}`);
			const { etag, updated } = stamp();
			Object.assign(event, patch, { etag, updated, id: eventId });
			recordChange(eventId);
			return event;
		},
		deleteEvent: (eventId) => {
			const event = events.get(eventId);
			if (!event) throw new Error(`stub: no event ${eventId}`);
			const { etag, updated } = stamp();
			event.status = "cancelled";
			event.etag = etag;
			event.updated = updated;
			recordChange(eventId);
			return event;
		},
		expireNextSyncToken: () => {
			expireOnce = true;
		},
		setPageSize: (size) => {
			pageSize = size;
		},
		setClock: (iso) => {
			clock = new Date(iso).getTime();
		},
		setFailures: (method, status, times) => {
			failures.set(method, { status, left: times });
		},
		setInsertDelay: (ms) => {
			insertDelayMs = ms;
		},
		close: () =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
			}),
	};
}
