# Segment 28 — Personal tracker

status: done (uncommitted)
commits: none — working tree at `08b06f0` plus the uncommitted Personal wave
gates: tsc=0 eslint=0 tests=3884/3884 (922 suites; personal: core 20, store 21, reminders 16, routes 8, view 12 = 77)
evidence: `NODE_ENV=test ./node_modules/.bin/tsx --test tests/*.test.ts tests/*.test.tsx` → 3884 pass · 0 fail (922 suites, ~262 s) · `npx tsc --noEmit` → 0 · `npx eslint .` → 0 · live acceptance: PENDING (see below)

## What landed

- An owner-only **Personal** tab at `/personal`, in the nav row after Academic (HeartPulse
  icon) with a quiet due-count badge. Guests are redirected to `/graph`, and personal data
  never exists in the guest process (separate DB).
- **Two kinds of item.** `elapsed` shows "Done today" / "1 day ago" / "N days ago" /
  "Not logged yet". `periodic` carries `intervalDays`; the due day is the local day of the last
  check-in plus the interval, shown as "Due in N days" / "Due today" / "N days overdue" with
  "Last done 2 days ago · every week".
- **All day math is whole local days in `Asia/Kuala_Lumpur`** (the app's pinned zone), not
  UTC/host-zone hour arithmetic.
- **One-tap Done** appends an append-only `personal_events` row; **Undo** deletes the latest.
  The drawer edits name/note/kind/interval/remind/hour, shows history, archives/unarchives, and
  hard-deletes.
- **Reminders.** A periodic item gets one reminder on its due day at a per-item hour (default
  09:00). The notification rides the existing outbox and `/api/waffle/schedule` under synthetic
  identity: `task_id = item.id`, `reminder_id = "personal:<itemId>"`, `personal_item_id =
  item.id`, `fire_at` = the scheduled instant. The shipped Android APK therefore rings personal
  alarms and its existing Complete/Snooze buttons work with **no APK rebuild**.
- **Schedule vs outbox copy.** `GET /schedule` emits a static body ("Due Fri 7 Nov · every
  week"); the outbox row carries status at fire time ("Due today · last done 7 days ago", or
  "2 days overdue · …" on a late tick).
- **Ack branches on `personal_item_id`.** Complete → `markPersonalDone`; Snooze moves
  `next_remind_at` only while the item is still awaiting this cycle (`archivedAt === null &&
  remind && nextRemindAt === null`), otherwise the stale snooze just acks; Dismiss acks only.
- **No quiet-hours deferral** — the per-item hour is an explicit owner choice. One reminder per
  cycle (plus phone Snooze), no daily nagging.

## Decisions and deviations

Recorded as **deviation #50** in `docs/waffle.md`. In short:

- Personal items are deliberately **not** tasks: no project, completion or board semantics, and
  they must not leak into Today/Tasks.
- Migration 4 is additive: `personal_items`, `personal_events`, `notifications.personal_item_id`,
  a partial `idx_notifications_personal`, plus the active/remind/event indexes;
  `SCHEMA_VERSION = 4`. Older builds stay readable for rollback.
- `next_remind_at` is a denormalised cache (like `reminders.next_fire_at`), recomputed on
  kind/interval/remind/hour/archive/check-in/undo — not on rename/note. `last_reminded_for` (the
  local due-day key) prevents an edit from re-announcing a cycle that already fired.
- A check-in acks pending alerts, and a stale phone Snooze cannot clobber a newer cycle.
- No APK/AppImage rebuild in this wave: the host-served UI is the delivery (stale artifacts are
  recorded in `HANDOFF.md` §6.2).

## Evidence

Files:

- `src/core/waffle/personal.ts` — pure status model, due/reminder instants, schedule and
  outbox copy.
- `src/server/waffle/personal.ts` — the store; `migrations.ts` v4; `scheduler.ts` due loop;
  `notifications.ts` fire/ack/schedule integration.
- `app/api/waffle/personal/**` — `route.ts` (list), `items/route.ts` (create),
  `items/[id]/route.ts` (get/patch/delete), `items/[id]/done/route.ts` (check-in),
  `events/[id]/route.ts` (undo).
- `app/personal/page.tsx`, `components/waffle/personal-view.tsx`,
  `components/waffle/personal-item-drawer.tsx`, `components/waffle/nav.tsx`; core/server
  barrels and `types.ts`.
- `tests/waffle-personal-core.test.ts` (20), `tests/waffle-personal-store.test.ts` (21),
  `tests/waffle-personal-reminders.test.ts` (16), `tests/waffle-personal-routes.test.ts` (8),
  `tests/waffle-personal-view.test.tsx` (12); nav and schema assertions updated.

Gates (conductor-run, final tree): **tsc 0 errors · eslint 0 errors · 3884 tests, 922 suites,
3884 pass, 0 fail** (~262 s).

### Gate repair (not part of the feature)

A pre-existing, unrelated test-only date-rot fix was made in `tests/gcal-completion.test.ts`:
`dueTask()` now passes `now: new Date("2026-11-01T00:00:00.000Z")` so the gcal dirty check no
longer compares against the wall clock. It failed identically on a clean HEAD worktree before
the fix; the file is 5/5 after.

## Live acceptance

Passed on the host side on 2026-11-05 (owner-device physical walk still pending). Pre-migration
snapshot `/home/waffle/.config/LearnHarness Waffle/data/backups/2026-11-05` (`waffle.db` 389120
bytes, 12 files). `node scripts/host/upgrade.mjs` built, curated the payload (`.git` stripped),
rsynced, restarted the host and applied migration 4; `waffle-guest` was restarted manually
afterwards (upgrade.mjs restarts only the host). `systemctl --user is-active waffle-host
waffle-guest` → `active` / `active`; `/api/health` on the listener and both loopbacks (3081 host,
3090 guest) returns `{"ok":true, …, "version":"0.3.10-waffle.0"}`; `/personal` on host loopback is
HTTP 200.

Live smoke on host loopback (reversible; the item was deleted afterwards): created a periodic
7-day 09:00 item, checked in with `at` 2 days ago → `doneCount` 1, `lastDoneAt` 2 days ago,
`nextRemindAt` `2026-11-10T01:00:00.000Z` (09:00 KL, 5 days ahead). `GET
/api/waffle/schedule?from=now&to=+14d` returned exactly one personal occurrence —
`taskId` = item id, `reminderId` = `"personal:<item id>"`, `fireAt`
`2026-11-10T01:00:00.000Z`, title `"Smoke test - safe to delete"`, body `"Due Tue 10 Nov · every
week"`, `actions: ["complete","snooze"]` — matching the outbox contract the APK resolves.
`DELETE` → 204 and the id left the list.

Remaining acceptance (owner-side, not a failure): open `/personal` on the phone/laptop and observe
a real phone alarm ring and exercise its Complete/Snooze.
