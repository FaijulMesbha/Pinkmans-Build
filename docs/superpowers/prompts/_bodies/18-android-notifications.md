---
# SEGMENT 18 — Android notifications

**Prompt id:** `18-android-notifications` · **Depends on:** 11, 17 · **Unblocks:** 19, 20
**Estimated work:** ~120k tokens · **Plan:** "Segment 18"

## Why

This is the feature the owner asked for first on the phone: reminders that ring on the X200
Pro, at the right second, even with the host off — with Complete and Snooze actions.

## Facts

- `mobile/` is a Capacitor **7.4.4** shell; `www/index.html` is a pairing launcher that
  hands off by top-level navigation to the host.
- Android: `minSdk 26`, `targetSdk 35`, `MainActivity.java`, `usesCleartextTraffic=true`,
  only `INTERNET` permission today.
- Capacitor 7-compatible plugins exist: `@capacitor/local-notifications@7.0.7`,
  `@capacitor/app@7.x`, `@capacitor/preferences@7.x`, `@capacitor/network@7.x`.
  **Do not** jump to Capacitor 8 or 8.x plugins.
- Build: `export PATH="$HOME/tools/node26/bin:$PATH"; cd mobile; npx cap sync android;
  cd android; export JAVA_HOME=$(ls -d ~/tools/jdk-21* | head -1); export ANDROID_HOME=~/Android;
  ./gradlew assembleRelease --no-daemon`.

## Your tasks

### 18.1 — plugins, permissions, channels

**Modify:** `mobile/package.json`, `mobile/android/app/build.gradle`,
`mobile/android/app/src/main/AndroidManifest.xml`,
`mobile/android/app/src/main/java/com/waffle/learnharness/MainActivity.java`.
**Create:** `mobile/android/app/src/main/java/com/waffle/learnharness/Alarms.java`,
`mobile/android/app/src/main/java/com/waffle/learnharness/BootReceiver.java`.

- Permissions: `POST_NOTIFICATIONS`, `SCHEDULE_EXACT_ALARM`, `RECEIVE_BOOT_COMPLETED`,
  `VIBRATE`.
- `BootReceiver` on `BOOT_COMPLETED` → `Alarms.rescheduleAll(context)`.
- Channels: `reminders` (high, vibration, lights off), `due-soon` (default), `capture` (low,
  silent). Created once in `MainActivity.onCreate`.
- `Alarms` is the only place that talks to `LocalNotifications`; keep it in Java to match
  `MainActivity` (no Kotlin plugin needed for this segment).

### 18.2 — schedule pull, local alarms, actions, ack

**Create:** `mobile/www/app/notifications.js`, `mobile/www/app/api.js`.
**Modify:** `mobile/www/index.html`.
**Create:** `mobile/tests/schedule.test.mjs` (+ `"test": "node --test tests"` in
`mobile/package.json`).

- `api.js`: a tiny client for the host — base URL + device cookie, `GET /api/waffle/schedule`,
  `POST /api/waffle/ack`, `POST /api/waffle/entries`; a timeout and a typed error.
- `notifications.js` (pure, testable in Node with injected stubs):
  - `toLocalNotifications(occurrences)` → one notification per occurrence, id = stable hash
    of `taskId + fireAt + reminderId` (32-bit positive), `schedule.at`, `allowWhileIdle: true`,
    `actionTypeId: "REMINDER"` with Complete / Snooze 10 min / Snooze 1 h / Tomorrow.
  - `diffSchedule(oldIds, newIds)` → cancel removed, schedule added, never duplicate.
  - `handleAction(action)` → ack payload.
- On app start and on `App.addListener("appStateChange", …)` active: fetch the schedule
  (next 30 days), `diffSchedule`, persist the ids in `Preferences`.
- Actions call `/api/waffle/ack`; when offline, queue in the same outbox shape as the web
  client (a small `mobile/www/app/outbox.js` is allowed) and drain on resume.
- Notification tap opens the host URL (task anchor optional).

### 18.3 — exact-alarm permission flow and boot

**Modify:** `Alarms.java`, `MainActivity.java`; **create**
`mobile/www/app/permissions.js`; `mobile/tests/permissions.test.mjs`.

- State machine: `unknown → granted → exact` / `denied` / `inexact`.
  `canScheduleExactAlarms()` (API 31+) → if false, show the settings intent
  (`ACTION_REQUEST_SCHEDULE_EXACT_ALARM`) with a one-line explanation; if the owner declines,
  fall back to inexact alarms and **say so** in the app (a quiet banner), never silently.
- `POST_NOTIFICATIONS` runtime request on first schedule (API 33+).
- Boot: re-arm from `Preferences` without a network call (the schedule is cached).
- OriginOS note: a "battery optimisation" row in the app that opens the system settings
  screen; do not claim it works.

## Pitfalls

- Notification ids must be positive 32-bit ints; hash collisions are possible — check and
  bump.
- Do not schedule more than ~200 alarms; 30 days of a few tasks is plenty. Cap and log.
- `LocalNotifications` on Android uses AlarmManager; `allowWhileIdle` matters.
- The host URL is `http://` on the tailnet in the current setup; keep
  `usesCleartextTraffic="true"`.
- `npx cap sync android` after every `www/` change, or the APK ships stale assets.
- Gradle heap is already tuned; do not raise it without recording why.
- Do not request background location here (segment 20).

## Acceptance

- The pure JS tests pass.
- The APK builds; the owner installs it; a reminder fires with the host powered off; the
  result (worked / blocked by OriginOS) is recorded in the progress report §10.
- Gates in `app/` are untouched and green.
