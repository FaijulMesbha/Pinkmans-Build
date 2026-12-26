# Segment 19 — Android capture/voice

status: done
commits: ef99df0, 05ae1e0
gates: tests=53/53 · gradle assembleDebug=PASS
evidence: `cd mobile && node --test tests` → 53/53 (37 existing + 9 capture queue + 7 voice/upload); `JAVA_HOME=… ANDROID_HOME=… ./gradlew assembleDebug --no-daemon -Dorg.gradle.jvmargs=-Xmx1536m` → BUILD SUCCESSFUL; app-debug.apk contains `assets/public/app/voice.js` and the `AudioCapture` + `waffle.share.v1` dex strings

## Tasks

- [x] 19.1 Offline capture sheet
- [x] 19.2 Share target, camera, native voice

## Notes

19.2 details (all in commit 05ae1e0):

- **Share**: `ACTION_SEND`/`text/plain` intent-filter on `MainActivity`; text is
  parked as `{text, at}` in Preferences key `waffle.share.v1` and the sheet is
  opened prefilled. Cold start works because Capacitor 7's `BridgeActivity.load()`
  calls `this.onNewIntent(getIntent())` (verified in the bundled source,
  `node_modules/@capacitor/android/capacitor/.../BridgeActivity.java` line 51); if
  the evaluateJavascript nudge fires before the shell JS exists it is a harmless
  no-op — the shell's boot `readShare()` picks the parked payload up regardless.
  Host page in front → the shell URL is reloaded (our JS only runs there).
- **Voice**: `AudioCapture.java` is a local Capacitor plugin via `registerPlugin`
  (the plan allowed either that or `@JavascriptInterface`; this one was picked for
  the bridge's permission plumbing — documented in the file header). AudioRecord,
  16 kHz mono PCM16, VOICE_RECOGNITION source, hard 5-minute cap on the native
  side, 44-byte little-endian WAV header written on stop, base64 across the
  bridge. `RECORD_AUDIO` with a permission alias + callback. No foreground
  service (documented in the header: only add one if the OS actually kills the
  recorder in background). Visible recording state in the sheet: elapsed/5:00
  line, Record→Stop, Save/Photo disabled, auto-stop on `appStateChange` inactive.
- **Camera**: `<input type="file" accept="image/*" capture="environment">` via
  Capacitor's file-chooser bridge, exactly per plan — no `@capacitor/camera`
  dependency was added (add one only if this fails on the owner's device).
- **CORS/cookie decision (documented in README §"The CORS/cookie decision" and
  the api.js header)**: every launcher→host call, media upload included, goes
  through native `CapacitorHttp` (`dataType: "formData"` for multipart, entry
  shape verified against `CapFormDataEntry` in the bundled @capacitor/core).
  Credentials ride because CapacitorCookies installs a process-default
  `CookieHandler` backed by `android.webkit.CookieManager`, so the `lh_device`
  cookie attaches to every native request. Browser/tests fall back to `fetch` +
  `credentials: "include"`. The stale README claim "mic needs https" is removed —
  voice is native now.
- **Offline voice/photo honesty**: media needs an entry id first (host multipart
  contract) and WAV bytes cannot live in Preferences, so when the host is
  unreachable a voice take is reported ("not kept") instead of queueing an
  unsearchable placeholder; a photo with text still queues the words and says the
  photo was not kept. Entry created but upload failed → no duplicate entry queued.

**On-device acceptance is PENDING (no device attached)** — exact steps for the
owner (plan §19 Acceptance):

1. Airplane mode: open the app → Capture → type a thought → Save → kill the app
   → reopen → the item is still queued with its count; turn the network back on
   (or tap the row) → it syncs exactly once.
2. In Chrome, share any page (or selected text) → Waffle in the share sheet →
   the capture sheet opens prefilled.
3. Host reachable: tap Record, grant the microphone permission on the first ask,
   speak a Bangla sentence, tap Stop → "Voice note saved … transcribing on the
   host" → search the host for the spoken words.
4. Let a recording run to 5:00 → it stops itself at the cap and still uploads.
5. Photo → the camera app opens (file chooser); attach + Save → the entry lands
   with its image. If the chooser or camera fails on this device, that is the
   trigger to add `@capacitor/camera` (recorded as the fallback decision).

Segment 20 (next wave) is unblocked: the capture sheet, share target and the
native `AudioCapture` plugin it may reuse are all committed.

## Blocked
(nothing)

## Deviations
(none — the choices above were allowances the plan left open, each documented in
the code and the README; no WAVE:DEVIATION block required)
