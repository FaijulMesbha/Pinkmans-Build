---
# SEGMENT 12 — Google Calendar

**Prompt id:** `12-google-calendar` · **Depends on:** 09, 11 · **Unblocks:** 17, 21
**Estimated work:** ~160k tokens · **Plan:** "Segment 12"

## Why

Google Calendar is the timeline the owner actually looks at. It is a mirror, never a
dependency: the app must work with Google disconnected, and a hand-moved event must move
the task.

## Read first

Design §9 (all of it) and the API docs for: service accounts, `calendars.insert`,
`acl.insert`, `events.insert/patch/delete`, `events.list` with `syncToken`,
`events.instances`. Use `fetch` + `jose` (already a dependency) for the JWT; do **not** add
`googleapis`.

## Your tasks

### 12.1 — service-account auth and the app calendar

**Create:** `src/server/waffle/gcal/auth.ts`, `gcal/client.ts`, `tests/gcal-auth.test.ts`.

```ts
export interface GcalState { status: "disconnected"|"connected"|"error"; calendarId: string|null; error: string|null }
export function connectServiceAccount(keyPath: string): Promise<GcalState>;
export function gcalState(): GcalState;
export function disconnectGcal(): void;
```

- Read the JSON key (`client_email`, `private_key`), sign a JWT with `jose` (RS256,
  `aud=https://oauth2.googleapis.com/token`, `scope=https://www.googleapis.com/auth/calendar.app.created`),
  exchange it for an access token, cache until 60 s before expiry.
- Find or create a calendar named **Waffle** (`calendarList` → `calendars.insert`), then
  `acl.insert` an `owner` rule for the owner's Gmail address (read it from settings; a
  `gcal_owner_email` field is allowed — add it to the settings block if missing, and say so
  in the progress report). Idempotent: reconnecting reuses the same calendar.
- Persist `calendar_id` in `gcal_state`, never the key material. `disconnectGcal` clears
  the token but keeps the calendar and the stored `gcal_events`.
- A malformed key returns `{ status: "error", error: <short> }` — never throws to the route,
  never logs the key.

### 12.2 — event mapping

**Create:** `src/server/waffle/gcal/mapping.ts`, `tests/gcal-mapping.test.ts`.

Pure functions: task/class-block/assessment → event body and back. Required fields:
`summary` (`[CODE] title` or `[PROJECT] title`), `description` (notes + `waffle://task/<id>`
+ priority), `start/end` (`date` for all-day, `dateTime` + `timeZone` for timed),
`recurrence` (one RRULE for a recurring task), `colorId` (project colour → the nearest
Google colour id; a fixed map is fine), `extendedProperties.private.waffleTaskId` +
`waffleKind`, `reminders` (relative offsets only, max 5, `useDefault: false`).

Tests: timed, all-day, recurring (one event, not N), class block (weekly RRULE bounded by
the term), assessment (all-day, `⚠` prefix), and the relative-reminder cap.

### 12.3 — push and pull

**Create:** `src/server/waffle/gcal/sync.ts`, `tests/gcal-sync.test.ts`.

```ts
export function enqueueGcalWrite(taskId: string): void;
export async function pollGcal(now?: Date): Promise<{ applied: number; conflicts: number }>;
export async function syncGcalNow(now?: Date): Promise<void>;
```

- Push: a coalescing queue (per task, 2 s debounce) that creates/patches/deletes. Store the
  returned `etag` and `updated` in `gcal_events`.
- Pull: every 5 minutes (start it from `src/instrumentation.ts`) and immediately after local
  writes; `events.list` with `syncToken`, `showDeleted=true`, `singleEvents=false`,
  `maxResults=2500`, pagination, store `nextSyncToken`; `410` → full resync.
- Conflict: compare event `updated` with the task's `updated_at` and the last-known
  `gcal_events.updated`; newer wins; both changed → newer wins and an `activity` row of kind
  `conflict` records both sides.
- Event deleted in Google → clear the task's `due_at`, keep the task, log it.
- Task deleted locally → delete the event on the next push.
- Tests run against a **loopback stub** Google API (same pattern as
  `tests/remote-access-proxy.test.ts`), never the real service.

### 12.4 — completion, deletion, offline tolerance

- One-off task completed → delete its event.
- Recurring task instance completed → find the instance (`events.instances?originalStart=`)
  and delete it (creates the EXDATE), leaving the series.
- A task deleted while Google was unreachable is deleted on the next successful push.
- An event deleted while the app was offline must not resurrect the old due date on the next
  poll. Test both directions.

### 12.5 — routes and settings

**Create:** `app/api/waffle/calendar/status/route.ts`, `connect/route.ts`, `sync/route.ts`;
**replace the stub** `components/settings/calendar-section.tsx` (segment 06 created it; you
own that file now — do not edit `settings-dialog.tsx`); `tests/gcal-routes.test.ts`.

- `status` returns `GcalState` + `lastPollAt` + `mirrorReminders`; `connect` takes the key
  **path** (never the key), validates, saves; `sync` forces a poll and returns counts.
- The settings section has: connected state, calendar name, "mirror reminders" toggle
  (`settings.waffle.mirrorRemindersToGcal`), last sync time, a disconnect button, and the
  one-line note that the phone app owns reminders after Phase C.

## Pitfalls

- Never log or return `private_key`. Redact any error message that could contain it.
- `syncToken` calls must keep the same `singleEvents` value across calls or Google 410s.
- `events.list` needs `timeMin` for the first full sync; pick one year back / two forward.
- `acl.insert` to the owner's Gmail is what makes the calendar visible in their UI — test it
  against the stub.
- Do not add an OAuth flow. Service account only. If the owner has not provided a key, the
  segment still ships: all tests use the stub, and the live check goes to §5 of the
  progress report as blocked-on-owner.
- Rate limits: exponential backoff on 429/5xx, max 5 attempts, then `gcal_state.error`.

## Acceptance

- Against the stub: create/update/delete round-trip, conflict rule, 410 resync, instance
  delete.
- With a real key (owner action): a task appears in the Waffle calendar, a manual move
  updates the task, completing it removes the event.
- Full gates green.
