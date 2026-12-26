# Segment 11 — Scheduler

status: done
commits: c4af725, 46f68b2, 3627e2e, 7ebaff3
gates: tsc=0 eslint=0 tests=49/49
evidence: node node_modules/tsx/dist/cli.mjs --test tests/waffle-scheduler.test.ts tests/waffle-notifications.test.ts tests/waffle-schedule-route.test.ts tests/waffle-quiet-hours.test.ts -> 49/49; node node_modules/typescript/bin/tsc --noEmit -> 0; node node_modules/eslint/bin/eslint.js . -> 0

## Tasks

- [x] 11.1 `next_fire_at` recomputation
- [x] 11.2 Notification outbox
- [x] 11.3 Schedule + ack routes
- [x] 11.4 Quiet hours

## Notes

WEB OF FILES (all within the segment's ownership):

- `src/core/waffle/notify.ts` — pure copy (`reminderCopy`: title = task title,
  body = "Due Nov 1 at 17:00" / "Due Nov 1" / null) and the quiet-hours rule
  (`quietHoursEnd`, `deferForQuietHours`). Shared by the tick and the schedule
  so the words and the deferral cannot drift. **Deliberately NOT appended to
  `src/core/index.ts`**: app/ does not need it (routes get everything through
  the server barrel).
- `src/server/waffle/scheduler.ts` — the one timer. `startScheduler` is a
  globalThis singleton (unref'd 15 s timer; a second call leaves the first
  timer alone), `tick(now)` returns the number of notifications written,
  `recomputeReminder(id, now)` refreshes the denormalised cache and never
  re-arms an occurrence at/before `last_fired_at`, `recomputeMissingReminders`
  is the boot backfill. `fireReminder` owns the due/task/quiet guards; the
  write itself is `recordFire` in notifications.ts (one transaction, one
  `waffle-changed` after commit). A failed fire logs and disables the
  reminder. A completed/archived task's stale cache is cancelled, not fired.
- `src/server/waffle/notifications.ts` — the outbox: `recordFire`,
  `pullNotifications(deviceId, since)`, `getNotification`, `ack`, and
  `scheduleOccurrences` (the phone payload). Every fire writes one activity
  row; ack writes one `notification.acked` row.
- `app/api/waffle/{schedule,ack,notifications}/route.ts` — thin handlers,
  error mapping through `../tasks/_shared.ts`, no SQL.
- `tests/waffle-{scheduler,notifications,schedule-route,quiet-hours}.test.ts`.

BARREL APPENDS (app/ may only import the barrels; appended, never reordered):

- `src/server/index.ts` gained, at the END:
  `export * from "./waffle/scheduler.ts";` and
  `export * from "./waffle/notifications.ts";` (two separate comments).
- `src/core/index.ts` was NOT touched (no core module needed by app/).

INSTRUMENTATION: `src/instrumentation.ts` already existed (created by the M3
remote-access work) despite the ownership table saying "11 creates the hook".
It was extended additively: the remote-access block is untouched, a second
contained `try` block starts the scheduler (segment 12 adds the Google block
beside it). Not recorded as a deviation — the file is segment 11's and 12
modifies it next wave.

INTERFACE DECISIONS SEGMENT 18 CONSUMES (the brief fixes the per-occurrence
shape but not the envelope/cursor; keep these exact):

- `GET /api/waffle/schedule?from&to&device` → a BARE JSON ARRAY of
  `{ id, taskId, reminderId, fireAt, title, body, actions: ["complete","snooze"] }`,
  sorted by `fireAt, id`, capped at 500 (`MAX_SCHEDULE_OCCURRENCES`). `id` is
  the first 32 hex chars of sha256(taskId|fireAt|reminderId) — stable across
  pulls and across quiet-hours deferral. `from`/`to` accept an ISO-8601
  instant or `YYYY-MM-DD` (local midnight, Asia/Kuala_Lumpur); `to` before
  `from` is 400.
- `device` on /schedule is accepted for the contract but the answer is
  device-independent today (reminders carry no device; A7 names the phone as
  the only notification device).
- `GET /api/waffle/notifications?since` → `NotificationRow[]` (camelCase, same
  shape as the core type), `fire_at > since` strictly, `since` an ISO-8601
  instant, acked rows excluded, ordered `fire_at, id`. Same cursor = same
  rows. The device comes from `x-lh-device-id` (the remote listener sets it;
  `?device` is the local fallback) and the header wins.
- `POST /api/waffle/ack` body `{ notificationId, action, at? }`, action
  `complete|snooze|dismiss`, returns the updated `NotificationRow`. Idempotent
  by notification id; an optional `Idempotency-Key` replays the first result.
  With no `at`, snooze uses `settings.waffle.snoozeDefaultMin` (10). `at` is
  the instant the phone's preset computes.
- Device model: fires write `device_id = NULL` (broadcast); a pull returns
  broadcast rows plus rows addressed to the pulling device. See the deviation.
- `delivered_at` is left NULL at write (the host cannot know when the phone
  received it, and the pull must stay mutation-free/idempotent); `acked_at`
  and `action` are stamped by `ack`.

QUIET HOURS (11.4): tick-time, inside = `fireAt` in local `[from, to)`; P1 is
exempt only while `p1Exempt` is true; the deferred instant is the window's end
(exclusive). The row is written at the window's end, never at the original
instant; a host that was down past the end fires exactly once with the
deferred instant as `fire_at`. The schedule applies the same deferral and
de-duplicates by occurrence id, so a recurring series inside one window arms
ONE alarm, not one per occurrence. An empty/invalid window (`from === to`) is
no window.

OTHER: location reminders never fire on the host and are excluded from
/schedule (the phone owns geofences; a later segment can add them). The
scheduler starts from instrumentation and only there; there is no timezone
setting to hang a recompute on (the app pins Asia/Kuala_Lumpur). Tests were
run one file at a time and as a set (49/49); the whole repository suite was
deliberately not run (the wave merge owns it).

## Blocked

(nothing)

## Deviations

<!-- WAVE:DEVIATION
id: 20
decision: Notification rows are written with `device_id` NULL (a broadcast to the one notification device) and a pull returns broadcast rows plus rows addressed to the pulling device, because reminder rows carry no device and owner ruling A7 names the phone as the only notification device.
reasoning: design §7.2 gives `notifications.device_id` and §11.2 speaks of "the phone", but no per-device reminder model and no stored phone-device id exist; writing any guessed device id would hide every notification from the real phone, and returning every device's rows would leak addressed rows. NULL means "the notification device", which A7 pins to one phone.
when: 2026-11-01
-->
