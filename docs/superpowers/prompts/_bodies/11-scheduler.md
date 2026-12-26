---
# SEGMENT 11 — Scheduler, reminders, notification outbox

**Prompt id:** `11-scheduler` · **Depends on:** 09 · **Unblocks:** 12, 17, 18
**Estimated work:** ~110k tokens · **Plan:** "Segment 11"

## Why

A reminder that fires late is worse than none. This segment owns the only timer in the app,
the durable notification outbox, and the exact answer to "what should the phone schedule".

## Your tasks

### 11.1 — `next_fire_at` recomputation and the tick

**Create:** `src/server/waffle/scheduler.ts`; `tests/waffle-scheduler.test.ts`.

```ts
export function startScheduler(opts?: { intervalMs?: number }): void;
export function stopScheduler(): void;
export function tick(now: Date): number;
export function recomputeReminder(id: string, now?: Date): void;
```

- `startScheduler` is a `globalThis` singleton (Next compiles routes separately); two calls
  leave one timer. Default interval 15 s. `unref()` the timer so tests exit.
- `tick(now)` selects `reminders WHERE enabled = 1 AND next_fire_at <= now` (indexed),
  fires each exactly once, advances `next_fire_at` with `nextFire()` (segment 04), and
  returns the count.
- Recompute on: task due change, reminder edit, completion, snooze, timezone change, and at
  boot for every reminder whose `next_fire_at` is null.
- Never fire a reminder whose task is completed for that occurrence.

### 11.2 — the notification outbox

**Create:** `src/server/waffle/notifications.ts`; `tests/waffle-notifications.test.ts`.

- Firing writes one `notifications` row (title/body from the pure copy function in
  `src/core/waffle/notify.ts`), sets `reminders.last_fired_at`, increments `fire_count`,
  and emits `waffle-changed`.
- `pullNotifications(deviceId, since)` returns rows ordered by `fire_at, id`, excluding
  acked ones, idempotent for the same cursor.
- `ack({ notificationId, action })`: `complete` completes the task (segment 09) and cancels
  sibling reminders; `snooze` sets `snoozed_until` and re-arms; `dismiss` marks it acked.
  All idempotent.
- Quiet hours: a P2–P4 reminder inside the window is **deferred** to the window's end (the
  row is written then, not now); P1 fires immediately. Never duplicate on window open.

Include the two awkward cases as tests: a task with a due time but no reminder (the
automatic one from 09.4 must fire), and a reminder whose task has no due time (absolute or
recurring only; still fires).

### 11.3 — the schedule and ack routes

**Create:** `app/api/waffle/schedule/route.ts`, `app/api/waffle/ack/route.ts`,
`app/api/waffle/notifications/route.ts`; `tests/waffle-schedule-route.test.ts`.

- `GET /api/waffle/schedule?from&to&device` → occurrences for that device:
  `{ id, taskId, reminderId, fireAt, title, body, actions: ["complete","snooze"] }`,
  stable ids (hash of task+occurrence+reminder), sorted, capped at 500.
- `POST /api/waffle/ack` → body `{ notificationId, action, at? }`; idempotent.
- `GET /api/waffle/notifications?since` → that device's rows.
- All three work over the remote door.

### 11.4 — quiet hours

**Modify:** `scheduler.ts`; `tests/waffle-quiet-hours.test.ts`.

- Read `settings.waffle.quietHours`; a reminder inside the window defers to the end of it
  unless priority 1 (or `p1Exempt` is off).
- A deferred reminder must not double-fire when the window opens; the `notifications` row is
  written once.

## Pitfalls

- Do not use `setInterval` in tests. Call `tick(fakeNow)` directly.
- `next_fire_at` is a **denormalised cache**: every path that changes a due time must call
  `recomputeReminder`, including the bulk routes and completion.
- Timezone: compare instants in UTC; convert to local only for display and quiet hours.
- The scheduler runs inside the Next server process; it must start from
  `src/instrumentation.ts` (like `applyRemoteAccessFromSettings`) and must be idempotent.
- Do not send OS notifications from the host. The outbox is data; the phone renders it.
- A failed fire (e.g. a bad rule) must log and disable that reminder, never spin.

## Acceptance

- Seeded data + `tick(now)` produces exactly one notification; a second tick at the same
  instant produces zero; snooze re-arms; complete cancels siblings.
- `/schedule` returns a payload the phone could schedule directly.
- Full gates green.
