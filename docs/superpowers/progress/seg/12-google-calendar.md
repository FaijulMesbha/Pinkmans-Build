# Segment 12 — Google Calendar

status: done
commits: b310e80, 6491841, d56bdb3, e8fb62a, 6c7bc75, ab420a2
gates: tsc=0 eslint=0 tests=58/58
evidence: node node_modules/tsx/dist/cli.mjs --test tests/gcal-auth.test.ts tests/gcal-mapping.test.ts tests/gcal-sync.test.ts tests/gcal-completion.test.ts tests/gcal-routes.test.ts -> 58/58; node node_modules/typescript/bin/tsc --noEmit -> 0; node node_modules/eslint/bin/eslint.js . -> 0

## Tasks

- [x] 12.1 Service-account auth + calendar
- [x] 12.2 Event mapping
- [x] 12.3 Push + pull
- [x] 12.4 Completion, deletion, offline tolerance
- [x] 12.5 Routes + settings UI

## Notes

**Files (all owned paths).**
- `src/server/waffle/gcal/client.ts` — endpoint seam (`setGcalEndpointsForTest`),
  globalThis token cache (60 s expiry margin), Google REST shapes, retry
  (429/5xx + network, exponential, MAX 5 = `GCAL_MAX_ATTEMPTS`), the scope
  `calendar.app.created`. `fetch` + `jose` only; no `googleapis`.
- `gcal/auth.ts` — key file → RS256 JWT → token exchange; find/create the
  "Waffle" calendar (persisted id checked first, then `calendarList`, then
  `calendars.insert`); `acl.insert` owner rule for `settings.waffle.gcalOwnerEmail`
  (409 = already shared, no owner email = step skipped, the UI collects it);
  `gcal_state` read/patch; `connectServiceAccount` / `gcalState` /
  `disconnectGcal` / `ensureAccessToken` / `gcalAuthed` / `gcalStatusReport`.
  Every failure is a STATE (`{status:"error", error:<fixed short line>}`),
  never a throw and never key text.
- `gcal/mapping.ts` — pure: task/class-block/assessment → event body, event
  start → due, colour map, `eventFingerprint`. `GCAL_TIME_ZONE` pinned.
- `gcal/sync.ts` — the coalescing push (bus listener → 2 s debounce →
  reconcile; `enqueueGcalWrite(taskId)` explicit per-task debounce), the
  syncToken pull, conflicts, instance deletes, offline retry, boot wiring.
- `gcal/settings.ts` — the two connection settings writes (mirror toggle +
  owner email) through the one settings record.
- `tests/gcal-stub.ts` — the loopback Google (not a `.test` file): token,
  calendarList/insert, acl, events insert/patch/delete, list with syncToken
  deltas + tombstones + pagination + a 410 trigger, instances/instance
  delete. Every gcal test runs against it; no live Google call was made.
- Routes: `app/api/waffle/calendar/{status,connect,sync,settings}/route.ts`.
- `components/settings/calendar-section.tsx` — the real section (connected
  state/calendar name, mirror toggle, last sync, connect form with key PATH +
  Gmail, disconnect, the Phase C one-liner).

**Test counts.** gcal-auth 11, gcal-mapping 16, gcal-sync 16,
gcal-completion 5, gcal-routes 10 = 58 node:test cases (16 suites).

**Contracts the next segments consume.**
- `GcalState = { status: "disconnected"|"connected"|"error"; calendarId;
  error }`. `gcalStatusReport()` adds `lastPollAt`, `calendarName` ("Waffle"
  once connected), `mirrorReminders`, `ownerEmail`.
- `GET /api/waffle/calendar/status` → that report.
- `POST /api/waffle/calendar/connect` body `{ keyPath: string, ownerEmail?: string }`
  → 200 `GcalState` (a bad key is 200 + status "error"); 400 only for a
  missing path / bad email shape; the response never contains key material.
  `DELETE /api/waffle/calendar/connect` → `GcalState` (disconnected, calendar
  id kept, token cleared).
- `POST /api/waffle/calendar/sync` → `{ applied, conflicts, ...GcalState,
  lastPollAt, calendarName, mirrorReminders, ownerEmail }`; 502 + the same
  report on a transport failure.
- `PATCH /api/waffle/calendar/settings` body
  `{ mirrorRemindersToGcal?: boolean, ownerEmail?: string|null }` → the new
  summary; `GET` returns it. **Extra to design §13** — see the deviation.
- `enqueueGcalWrite(taskId)`, `flushGcalQueue()`, `pollGcal(now?)`,
  `syncGcalNow(now?)`, `startGcal()`, `stopGcal()`,
  `setGcalTimingsForTest()`; `gcalState()` / `readGcalStateRow()`.

**Storage decisions.**
- `gcal_state` (id=1) is the connection/sync source of truth: `calendar_id`,
  `sync_token`, `last_poll_at`, `last_full_sync_at`, `status`, `error`.
  `settings.waffle.calendarId` is mirrored for design §7.5 (write failure is
  logged, never fails the connect).
- The service-account key PATH is stored in `sync_state` under
  `gcal_key_path` (path only, never key material) so the host reconnects on
  boot without the owner re-entering it. `disconnectGcal` deletes that entry.
- `gcal_events.raw` holds `{ event, taskUpdatedAt, fingerprint, exdates }`:
  the last Google body, the task `updated_at` at last write (conflict
  detection), the mapped-body fingerprint (no echo PATCHes) and the
  occurrences already EXDATEd (no repeated instance deletes). `task_id` is
  the task the event mirrors.
- Activity kinds written here: `conflict` (payload has eventId,
  localUpdated, remoteUpdated, winner "local"|"remote") and
  `gcal.event-deleted` (payload eventId, previousDueAt). Task mutations
  themselves keep segment 09's activity rows/events.

**Behaviour.**
- Push: the `waffle-changed` listener coalesces a burst into one reconcile
  after 2 s, then pushes AND pulls immediately (design §9.3). A reconcile
  diffs every task against its mirror row, so a write that happened while
  Google was unreachable (including a soft/hard task delete) is repaired on
  the next successful push. `enqueueGcalWrite` is the explicit per-task path
  (used by the pull's local-wins branch and available to later callers).
- Pull: `events.list` `showDeleted=true&singleEvents=false&maxResults=2500`,
  paginated; first full sync `timeMin` = now − 365 d, `timeMax` = now +
  730 d; `nextSyncToken` stored. 410 → token dropped, one full window
  resync, and a sweep treats mirror rows missing from that window as
  deleted (clears due, logs `gcal.event-deleted`).
- Conflict: remote `updated` vs the task's `updated_at` and the last-pushed
  `taskUpdatedAt`. Both moved → newer instant wins; a `conflict` activity
  row records both sides; local wins enqueues the push.
- Revival guard: a pull never applies a due to a completed/archived task or
  to a task whose due was locally cleared — the local intent wins and the
  stale event is deleted. This is the 12.4 "must not resurrect" rule.
- Completion: one-off → event deleted; recurring → `events.instances`
  `?originalStart=` then an instance DELETE (the EXDATE), series kept and
  patched to the next occurrence. The `exdates` ledger prevents repeat
  deletes across polls.
- `settings.waffle.mirrorRemindersToGcal=false` sends no `reminders`
  overrides (`useDefault:false` always); toggling it back restores them on
  the next push. Absolute reminders never reach an event.
- Retry: 429/5xx/network → exponential backoff, max 5, then
  `gcal_state.status="error"` with one short line; a later successful poll
  clears it. The app never depends on Google (design §9.4).

**Barrel / instrumentation appends (recorded per the conductor note).**
`src/server/index.ts` got THREE appended lines at EOF (never reordered):
`export * from "./waffle/gcal/auth.ts";`, `"./waffle/gcal/sync.ts";`,
`"./waffle/gcal/settings.ts";`. `src/core/index.ts` was NOT touched (app/
needs nothing from a gcal core module). `src/instrumentation.ts` kept both
existing blocks untouched and gained a third contained `try` block calling
`startGcal()` from `./server/waffle/gcal/sync.ts`.

**Known gaps / carry forward.**
1. Class blocks and assessments are MAPPED (`classBlockToEvent`,
   `assessmentToEvent`, tested) but not enrolled in the push/pull queue,
   which is task-keyed (brief 12.3/12.4 define only tasks). A later segment
   that owns the academic surfaces must add their enrolment; `class_blocks.
   gcal_event_id` is available for it. Do not assume the calendar already
   shows blocks/assessments.
2. There is no component-render test for `calendar-section.tsx` (not in the
   plan's test list); it is covered by `tsc`, eslint and the route tests it
   calls. The settings dialog's SSR nav test still renders it (effects do not
   run server-side).
3. The live-Google acceptance is blocked on the owner's key — see `## Blocked`.
4. The `ownerEmail` field in the status report is additive to brief 12.5's
   three fields; it prefills the connect form (the settings record already
   exposes it).

## Blocked

Live acceptance only (owner action, Q-001): no Google service-account key
exists for this worktree, so "a task appears in the Waffle calendar, a
hand-moved event updates the task, completing it removes the event" against
the REAL service was not run and no live Google call was attempted (hard
rule). Every behaviour that acceptance exercises is proven against the
loopback stub. No segment task is blocked by this; `status: done` stands.
Host setup (segment 17) must document: put the service-account JSON
somewhere the host can read, then Settings → Calendar → key path + the
owner's Gmail (the ACL step needs both).

## Deviations

The connection settings (mirror-reminders toggle + owner email) are written
by `PATCH /api/waffle/calendar/settings`, an additive route inside this
segment's owned tree; design §13 lists only status/connect/sync/delete for
the calendar.

<!-- WAVE:DEVIATION
id: 24
decision: The Calendar connection settings ("mirror reminders" toggle and the owner Gmail used for the calendar ACL) are written by PATCH /api/waffle/calendar/settings, and the status payload carries ownerEmail for the connect form.
reasoning: PUT /api/settings/[section] only accepts the registered SETTINGS_SECTIONS and `waffle` is not one of them (src/server/settings-body.ts is outside this segment's ownership), while brief 12.5 requires the section's toggle to write settings.waffle.mirrorRemindersToGcal. The route lives under app/api/waffle/calendar/**, which this segment owns, and is additive to design §13's three calendar verbs.
when: 2026-11-01
-->
