---
# SEGMENT 20 — Android widget, Quick Settings tile, geofences

**Prompt id:** `20-android-widgets` · **Depends on:** 19 · **Unblocks:** 21
**Estimated work:** ~120k tokens · **Plan:** "Segment 20"

## Why

The home-screen widget is the ten-second capture path; the tile is the lock-screen backup.
Location reminders are last because they are the most fragile thing on Android.

## Your tasks

### 20.1 — Glance widget and Quick Settings tile

**Create:** `mobile/android/app/src/main/java/com/waffle/learnharness/widget/TaskWidget.kt`,
`widget/WidgetReceiver.kt`, `widget/WidgetUpdater.kt`,
`tile/CaptureTileService.kt`,
`mobile/android/app/src/main/res/xml/task_widget_info.xml`,
`mobile/android/app/src/main/res/layout/widget_capture.xml` (if needed).
**Modify:** `mobile/android/app/build.gradle` (Kotlin plugin + `androidx.glance:glance-appwidget:1.1.1`),
`AndroidManifest.xml`.

- Widget shows today's tasks (from the cached schedule in `Preferences`) with tap-to-complete
  and a "Capture" row that opens the capture sheet; support 2×2 and 4×2 sizes.
- Update the widget from `WidgetUpdater.refresh(context)` whenever the schedule is refreshed
  or a task completes; no background polling.
- Quick Settings tile (`TileService`): tap opens the capture sheet; long-press opens the app.
- If Kotlin cannot be added cleanly to this project, fall back to a Java
  `AppWidgetProvider` with a RemoteViews layout — a working widget matters more than Glance.
  Record the choice.

### 20.2 — geofences

**Create:** `mobile/android/app/src/main/java/com/waffle/learnharness/Geofences.java`;
**modify** `Alarms.java`, `MainActivity.java`, `AndroidManifest.xml`;
`mobile/tests/geofence.test.mjs`.

- Dependency: `com.google.android.gms:play-services-location:21.3.0`.
- Permissions: `ACCESS_FINE_LOCATION`, `ACCESS_BACKGROUND_LOCATION` (requested in two steps,
  with an explanation), `RECEIVE_BOOT_COMPLETED` already present.
- Map at most **20** location reminders to geofences (radius 150 m default, 100–500 clamp),
  drop those without coordinates, and re-register on boot.
- A geofence transition fires the same notification shape as a timed reminder.
- Pure mapping test: reminder → geofence request (id stable, radius clamped, cap enforced).

## Pitfalls

- Glance requires Kotlin + Compose; adding the Kotlin Gradle plugin to a Java project is a
  real change. Do it in one commit, bump nothing else.
- `compileSdk` is 35; Glance 1.1.x works. Do not bump to Glance 1.2 + Kotlin 2.x without
  checking the AGP version first.
- Widgets cannot do network I/O; they read the cached schedule and refresh on app events.
- Geofences are unreliable on OriginOS: document the battery-exemption requirement and test
  on the device. A false negative is acceptable if it is recorded honestly; a silent
  failure is not.
- `ACCESS_BACKGROUND_LOCATION` cannot be requested in the same dialog as fine location on
  API 30+; guide the user to "Allow all the time" and detect the state.

## Acceptance

- The widget shows today's tasks and its Capture row opens the sheet.
- The tile opens capture.
- A location reminder fires on arrival (or the owner records the OriginOS block).
- APK builds; results in §10.
