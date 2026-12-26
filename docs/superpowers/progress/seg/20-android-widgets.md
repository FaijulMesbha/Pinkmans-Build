# Segment 20 — Android widget/geofence

status: done
commits: a52300b, f2bc428, 1209b61
gates: tests=63/63 · gradle assembleDebug=PASS
evidence: `cd mobile && node --test tests` → 63/63 (53 pre-existing + 10 geofence mapping); `JAVA_HOME=… ANDROID_HOME=… ./gradlew assembleDebug --no-daemon -Dorg.gradle.jvmargs=-Xmx1536m` → BUILD SUCCESSFUL; app-debug.apk carries `provides-component:'app-widget'`, the `.widget.WidgetReceiver` receiver + `.tile.CaptureTileService` service + `QS_TILE_PREFERENCES` filter in the merged manifest, `ACCESS_FINE_LOCATION` + `ACCESS_BACKGROUND_LOCATION`, the `Geofences$TransitionReceiver`, `assets/public/app/geofence.js`, and geofencing classes in classes.dex (`aapt2 dump badging/xmltree/permissions`, `unzip -p … classes.dex | strings`)

## Tasks

- [x] 20.1 Glance widget + QS tile
- [x] 20.2 Geofences

## Notes

DECISION: **Kotlin + Glance was kept** — the Java `AppWidgetProvider` fallback was NOT
needed. Network reaches maven central/google maven, and Capacitor 7 already pins
Kotlin 1.9.25, so the Kotlin plugin landed with zero version churn:

- `android/build.gradle` — one classpath line: `org.jetbrains.kotlin:kotlin-gradle-plugin:1.9.25`.
- `android/app/build.gradle` — `apply plugin: 'kotlin-android'`, `buildFeatures.compose true`,
  `composeOptions kotlinCompilerExtensionVersion '1.5.15'` (the official pairing for Kotlin
  1.9.25), `kotlinOptions.jvmTarget '21'` (**must** match this module's javac target — AGP 8.7
  picks 21 here, not the old 1.8 default; the first build failed on exactly that check),
  and `androidx.glance:glance-appwidget:1.1.1`.
- Glance 1.1.1's update API is `GlanceAppWidget.updateAll(context)` (the one-arg `update`
  extension does not exist — javap'd the AAR to confirm).

FILES (all in `mobile/`, commits a52300b / f2bc428 / 1209b61):

- `widget/TaskWidget.kt` — Glance widget, `SizeMode.Responsive` (2×2: capture + 2 tasks;
  4×2: capture + 6). Reads ONLY the cached schedule (`waffle.alarms.v1` in `CapacitorStorage`,
  via `widget/WidgetData.kt`): no network, no polling — `widget/WidgetUpdater.kt` (the
  `Widget` Capacitor plugin, `WidgetUpdater.refresh(context)` static) repaints it after every
  sync or ack. Task-row tap = complete via `actionStartActivity` → `MainActivity` extras
  `waffle.action`/`waffle.alarm.id`/`waffle.alarm.data`; Capture row → `waffle.open.capture`.
  `res/xml/task_widget_info.xml` targets 4×2, resizes to 2×2, `updatePeriodMillis=0`;
  `res/layout/widget_capture.xml` was NOT needed (Glance's `glance_default_loading_layout`
  serves as initialLayout). `res/drawable/ic_tile_capture.xml` is the tile glyph.
- `tile/CaptureTileService.kt` — tap opens the capture sheet (PendingIntent overload on
  API 34+, deprecated Intent form below); long-press opens the app via the platform's
  `QS_TILE_PREFERENCES` intent-filter on `MainActivity` (documented override of the App Info
  screen — no long-press API exists beyond it).
- `MainActivity.java` — handles the widget/tile extras with the share flow's park-then-nudge
  pattern: `waffle.open.v1` (`{open:"capture"}`) for the sheet, and widget completes are
  parked into `waffle.pending-actions.v1` in the EXACT record shape a notification action
  button writes, so the existing shell drain/ack/outbox path is reused untouched.
- `www/app/main.js` — `openCapture`/`drainPending` exposed on `window.waffleShell`
  (`readShare`-style nudges, boot-read fallback), `refreshWidget()` after syncs and acks,
  and the geofence block: pull `GET /api/waffle/reminders?enabled=true` + `GET
  /api/waffle/tasks` (for titles), map, register, and render the honest `#geo-line`
  (`www/index.html`): armed / "needs location permission — tap" / "needs Allow all the
  time — tap" / not synced. The two permission steps are separate dialogs driven by the
  `Geofences` plugin (`requestFine` then `requestBackground`; API 30+ auto-denies them
  combined).
- `www/app/geofence.js` (pure, 10 tests in `tests/geofence.test.mjs`) — reminder → geofence
  request: id IS the reminder id (stable), radius 150 m default clamped 100–500, ≤20
  fences in host order, rows without usable coordinates dropped, disabled/non-location
  skipped, cache round-trip (`waffle.geofences.v1`).
- `Geofences.java` — Capacitor plugin (`status`/`requestFine`/`requestBackground`/`register`
  with Capacitor permission aliases, same pattern as `AudioCapture`), caches every register
  (the intent survives a permission gap; `registered:0` + `reason` is reported, never
  swallowed), registers via `GeofencingClient` remove-then-add (idempotent across boots),
  `TransitionReceiver` posts ENTER arrivals in the timed-reminder shape (`reminders`
  channel, task title, place body, tap opens the app, plugin's own default small icon).
  `Alarms.rescheduleAll` now calls `Geofences.reRegister(context)` first — that is the boot
  path (`BootReceiver` unchanged), and it must run even when the alarm cache is empty.

ORIGINOS (recorded honestly in `mobile/README.md` §"OriginOS honesty"): geofences can be
throttled or dropped even WITH the battery exemption. A false negative is a recorded
possibility; the refusal to hide one is built in — every register failure and transition
error is logged, and the geo line never claims "armed" unless play services accepted the
set. Geofence notifications deliberately have NO action buttons (deviation 40): the host
never fires a notification row for a location reminder, so an ack would sit in the outbox
forever.

ON-DEVICE ACCEPTANCE: PENDING — no device was attached to this segment. Exact owner steps
(placement, sizes, row taps, tile tap + long-press, the two-step location grant, an arrival
walk-test) are written out in `mobile/README.md` §"On-device acceptance (pending)". The
outcome — worked, or blocked-by-OriginOS — belongs in the progress report §10, which is
wave-merge-owned.

NODE_MODULES: unchanged policy — 11 tracked-tree entries under `node_modules` show churn
(glance/compose/play-services are Gradle-side, not npm); nothing under `node_modules` was
ever staged. The working tree is otherwise clean at f2bc428 + the README commit.

## Blocked

(nothing — only the owner-device acceptance above remains, which is the segment's recorded
pending state, not a blocker)

## Deviations

Ids renumbered 40→47 and 41→48 when the conductor appended these rows to `docs/waffle.md`; 40
and 41 had already been taken by the app-side W12 segments.

<!-- WAVE:DEVIATION
id: 47
decision: Geofence arrival notifications carry no Complete/Snooze buttons — the arrival banner is title/body/tap only, and completing a location task happens in the app.
reasoning: The host's scheduler deliberately never fires `kind='location'` reminders (design §8.2), so there is no `notifications` row to ack and no snoozable reminder instant the phone can name; a pressed button would sit in the ack outbox forever as `hold` — precisely the silent failure brief 20 forbids. The "same notification shape" is kept where it counts: `reminders` channel, task title, place body, tap-to-open, the plugin's own small icon.
when: 2026-11-02
-->

<!-- WAVE:DEVIATION
id: 48
decision: Segment 20 edited more mobile files than its task list names — `www/app/geofence.js` (new), `www/app/api.js` (two client methods), `www/app/main.js`, `www/index.html`, `android/build.gradle` (root classpath), `MainActivity.java` (20.1 intent handling), plus `widget/WidgetData.kt` and `res/drawable/ic_tile_capture.xml` (new).
reasoning: The named file lists could not carry the features: the geofence mapping must be pure JS for the required `tests/geofence.test.mjs`, a widget needs a data reader and a tile needs an icon, and the tile/widget/tap intents land in `MainActivity` whether the list names it or not. The mobile repo is serial (no parallel writers), every edit stays under `mobile/`, and `Alarms.java`/`MainActivity.java`/`AndroidManifest.xml` were named in the brief itself.
when: 2026-11-02
-->
