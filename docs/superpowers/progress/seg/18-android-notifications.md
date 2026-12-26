# Segment 18 — Android notifications

status: blocked
commits: 6257e66, e521491, 6689e91, a00614c
gates: tsc=n/a eslint=n/a tests=37/37
evidence: `cd mobile && node --test tests` → 37/37 (schedule/permissions/outbox/API); `npx cap sync android && ./gradlew assembleRelease --no-daemon` → BUILD SUCCESSFUL, `android/app/build/outputs/apk/release/app-release.apk` 3.0 MB with POST_NOTIFICATIONS + SCHEDULE_EXACT_ALARM + RECEIVE_BOOT_COMPLETED + VIBRATE, the BootReceiver receiver, the `Alarms`/`BootReceiver`/`MainActivity` classes in classes.dex and `assets/public/app/*.js` + `index.html` in the APK (`aapt2 dump permissions` / `unzip -l`). `git -C app status` shows only this segment file — app/ gates untouched.

## Tasks

- [x] 18.1 Plugins + permissions + channels
- [x] 18.2 Schedule pull, alarms, actions, ack
- [x] 18.3 Exact-alarm flow + boot re-arm

## Notes

FILES (all in `mobile/`, all committed):

- `www/index.html` — the launcher now carries the reminder panel (quiet banner, headline/detail,
  actions, the OriginOS battery row, a sync line) and loads `./app/main.js` as a module. The
  Connect path calls `window.waffleShell.syncFor(url)` before the handoff (capped at 5 s) so the
  first session arms alarms; navigation is unchanged.
- `www/app/native.js` — the shell pages have NO `@capacitor/core` JS bundle (no bundler), so this
  wraps the runtime the native bridge actually injects: `window.Capacitor.toNative` /
  `addListener`. (Capacitor also injects generated `Capacitor.Plugins.<name>` proxies; `toNative`
  is the same call they make.)
- `www/app/api.js` — base URL (pairing token stripped) + device cookie (the native HTTP layer
  attaches the WebView's `lh_device` cookie via Capacitor's cookie handler), `schedule`,
  `notifications`, `ack`, `capture`, `pair`, timeout and typed `ApiError`
  (`timeout|network|http|protocol|config` + `retryable`). Transport: `CapacitorHttp` natively
  (cross-origin/mixed-content impossible in the shell), `fetch` fallback.
- `www/app/notifications.js` — pure: stable positive int32 ids (FNV-1a of
  `taskId|fireAt|reminderId`, bump on collision, identical occurrences de-duplicated), one alarm
  per occurrence (`schedule.at` in the plugin's `…SSSZ` format, `allowWhileIdle: true`,
  `actionTypeId: "REMINDER"`, channel `reminders`, extra `{occurrenceId, taskId, reminderId,
  fireAt, hostNotificationId}`), `diffSchedule`, `annotateOccurrences`, `handleAction`
  (Complete / Snooze 10 min / 1 h / Tomorrow 09:00 local), and the boot cache `waffle.alarms.v1`.
- `www/app/outbox.js` — same shape/semantics as the web client (`app/lib/outbox.ts`): injected
  storage, oldest-first, stops on a transient failure, parks a permanent 4xx. One addition:
  `hold` (valid but the host has not fired that reminder yet) rotates the op to the back instead
  of blocking every later ack.
- `www/app/permissions.js` — pure state machine `unknown → denied | granted → exact | inexact`
  (`evaluatePermission`), the copy/banner/actions for each state, `exactChoiceAfterReturn`, and
  the battery row (opens the screen, promises nothing).
- `www/app/main.js` — the glue: start + `appStateChange` (active) → pull the 30-day schedule,
  pull `/notifications?since` to learn the host row ids, annotate, map, diff, cancel, arm
  (re-arming anything missing from `getPending`), cache, drain the outbox; notification action
  → ack or queue; tap → open the host; drains parked actions.
- `Alarms.java` — channels (`reminders` high/vibrate/lights off, `due-soon` default, `capture`
  low/silent), `canScheduleExactAlarms`, `rescheduleAll` (replays the cached payload through the
  plugin's own Java scheduler, skipping past instants), plus the `Alarms` plugin methods
  (`getStatus`, `openExactAlarmSettings`, `openNotificationSettings`,
  `openBatteryOptimizationSettings`). The only Java class that touches LocalNotifications.
- `BootReceiver.java` — BOOT_COMPLETED/QUICKBOOT_POWERON → `Alarms.rescheduleAll` (no network).
- `MainActivity.java` — registers the `Alarms` plugin, creates channels, and parks notification
  actions in Preferences when the WebView is on the host page (see deviation 30).

WIRE CONTRACT (important for the next agent): the schedule id is `sha256(taskId|fireAt|
reminderId)[:32]`, but the host's `notifications.id` is `newId(now)` minted when the reminder
FIRES. They are not the same value, so `POST /api/waffle/ack` cannot take the schedule id. The
shell therefore pulls `/api/waffle/notifications?since` at every sync, matches
`taskId+reminderId+fireAt` and stores the row id in the alarm's `extra.hostNotificationId`; on an
action it acks that id, and if the host has not fired the reminder yet the op waits in the outbox
(`hold`) and resolves on a later drain. Everything here uses the pinned route shapes; nothing in
app/ was changed.

EXACT ALARMS: the app *presents* `ACTION_REQUEST_SCHEDULE_EXACT_ALARM` (explanation + "Allow
exact alarms" button) rather than launching a system screen unprompted on every start; returning
without the grant records `declined` and the quiet "reminders may ring late" banner. Below API 31
the state is `exact` directly. POST_NOTIFICATIONS is requested once on the first schedule
(Android 13+). Inexact fallback is the plugin's own `setAndAllowWhileIdle` path — we never claim
it is exact.

BOOT: our cache (`CapacitorStorage` → `waffle.alarms.v1`) is replayed with no network; the
plugin's own `LocalNotificationRestoreReceiver` also runs on BOOT_COMPLETED and (by its design)
rings a reminder missed while the phone was off ~15 s after boot. Our path arms only future
instants and writes the same ids, so the two cannot duplicate.

SHELL-ONLY JS: Capacitor injects its bridge only for the app origin, so no code of ours runs on
the host-served page. Schedule refresh therefore happens on shell start and while the shell is
foreground (and on Back from the host page); actions pressed while the host page is in front are
parked by MainActivity and drained on the next shell load. This is the honest limit of the
"launcher hands off by top-level navigation" design; it is documented in `mobile/README.md`.

GENERATED FILES: `android/capacitor.settings.gradle` and `android/app/capacitor.build.gradle` were
regenerated by `npx cap sync android` and committed (they wire the four plugin projects).
`android/app/src/main/assets/**` and `android/app/capacitor.plugins.json` are gitignored and
regenerated by every sync. `android/app/build.gradle` needed no change — the plugin dependencies
are generated into `capacitor.build.gradle`.

NODE_MODULES: this repo tracks `node_modules/` (3622 files in the M4 commit), but I did NOT add
the four new plugin trees (~4958 files, ~30 MB) — dependency source is `package.json` +
`package-lock.json`, and the documented runbook starts with `npm install`. The working tree
therefore still shows untracked `node_modules/@capacitor/{app,local-notifications,network,
preferences}/`, a modified `node_modules/.package-lock.json`, and the 8 pre-existing
`node_modules/.bin/*` deletions (not mine, never staged).

APK: `mobile/android/app/build/outputs/apk/release/app-release.apk` (3.0 MB, self-signed, built
2026-11-01 18:09 with the final code).

## Blocked

Only the owner-device acceptance remains. Tasks 18.1–18.3 are implemented, tested and committed;
the APK builds and is NOT installed on the X200 Pro (the owner's action, per the conductor note).
Exact steps for the owner:

1. Install: `~/Android/platform-tools/adb install -r /home/waffle/learnharness-rebuild/mobile/android/app/build/outputs/apk/release/app-release.apk`
   (USB debugging on), or copy the APK to the phone and open it (allow "install unknown apps").
2. Open the app, paste the host pairing URL (`http://100.124.202.57:3081/?key=…`) and Connect.
   Grant **Notifications** when asked, and tap **Allow exact alarms** (the system screen) — the
   launcher's panel must then read "Reminders are armed". Optionally open the **Battery
   optimisation** row.
3. Create a reminder on the host due in ~3 minutes, press Back to the launcher (or reopen the
   app) so the status line arms it, then make the host unreachable for the test. Either stop only
   the Waffle unit (`systemctl --user stop waffle-host`, then `start` it again) — **do not reboot
   the box, it runs the ERP** — or put the phone in airplane mode; both prove the alarm is local.
4. Confirm it rings at the second with Complete / Snooze 10 min / Snooze 1 h / Tomorrow, and that
   Complete/Snooze reaches the host once it is reachable (task completed / reminder snoozed).
5. Record worked / blocked-by-OriginOS in the progress report §10 — that file is wave-merge-owned,
   a worker must not edit it.

If the conductor accepts an owner-gated acceptance as `done` (the precedent segment 17 set for its
reboot drill), flipping `status: blocked` to `status: done` above is the only change needed.

## Deviations

<!-- WAVE:DEVIATION
id: 29
decision: The phone shell pairs itself from the launcher (POST /api/pair with the ?key token carried by the stored QR URL) when the host API answers 401, instead of waiting for the host-served pairing page to do it.
reasoning: The launcher hands off to the host by top-level navigation and the host-served page runs none of the shell's JS, so without pre-pairing no schedule pull can happen until the next cold start — the reminders created in the session right after pairing would not ring, which is the feature the owner asked for. The host's pairing page and the pairing token are untouched: a bad/rotated token still falls back to the page, and a paired device skips it as before.
when: 2026-11-01
-->

<!-- WAVE:DEVIATION
id: 30
decision: Notification actions that arrive while the WebView is showing the host page are parked in Preferences by MainActivity and drained by the shell on its next load, rather than being acked from JS at press time.
reasoning: Capacitor injects its bridge (and therefore any of our code) only for the shell origin, while the action PendingIntents launch MainActivity regardless; without parking, Complete/Snooze pressed while the app sat on the host page would be silently lost. Parking keeps the design's "ack the action, never lose it" promise without a second native HTTP client or duplicated snooze arithmetic.
when: 2026-11-01
-->
