---
# SEGMENT 19 — Android offline capture, share, voice

**Prompt id:** `19-android-capture` · **Depends on:** 18 · **Unblocks:** 20
**Estimated work:** ~110k tokens · **Plan:** "Segment 19"

## Why

The phone is where a thought appears and disappears. Capture must work with the host
unreachable, from the launcher and from other apps, by typing or speaking (English or
Bangla).

## Your tasks

### 19.1 — the offline capture sheet

**Modify:** `mobile/www/index.html`; **create** `mobile/www/app/outbox.js`;
`mobile/tests/outbox.test.mjs`.

- The launcher keeps its pairing UI but gains a **Capture** sheet that works with no host:
  textarea, kind chips, Save. It writes to `Preferences` (a JSON array, capped at 500) and
  renders a queued list with a count.
- Drain on launch, on network regain (`@capacitor/network`), and when the user taps a queue
  row. Each op has an `idempotencyKey` generated at save time; clear only on success.
- Show the last 20 queued items and a one-line "will sync when reachable".
- Queue items survive an app kill (Preferences is persistent).

### 19.2 — share target, camera, native voice

**Modify:** `AndroidManifest.xml`, `MainActivity.java`;
**create** `mobile/android/app/src/main/java/com/waffle/learnharness/AudioCapture.java`,
`mobile/www/app/voice.js`; `mobile/tests/voice.test.mjs`.

- Share: `ACTION_SEND` + `text/plain` intent filter; `MainActivity` reads `EXTRA_TEXT`,
  stores it, and opens the capture sheet prefilled. Register it as a share target in the
  manifest so Chrome/other apps show Waffle.
- Camera: use `<input type="file" accept="image/*" capture="environment">` first (the
  WebView bridge handles it); only add `@capacitor/camera` if that fails on the device.
- Voice: native `AudioRecord`, 16 kHz mono PCM16, WAV header written in `AudioCapture`,
  `RECORD_AUDIO` permission, start/stop exposed to the WebView through a small Capacitor
  plugin (`registerPlugin` server-side or `@JavascriptInterface` — pick the simpler one and
  document it). Upload the WAV to `/api/waffle/media`; the host transcribes (segment 08).
- A max recording length (5 min) and a visible recording state.

## Pitfalls

- The launcher runs at `https://localhost` (Capacitor's origin); it cannot call the host's
  API with cookies by default (cross-origin). Post from the **native** side or use the
  host's own origin after navigation. Document the choice; do not fight CORS blindly.
- Cleartext http to the tailnet is allowed; `getUserMedia` is not available there, which is
  why voice is native.
- WAV: 44-byte header, little-endian, sample rate 16000, mono, 16-bit.
- Do not add a foreground service for recording unless the OS kills the recorder; if you do,
  add the matching `FOREGROUND_SERVICE_MICROPHONE` permission and a notification.
- The queue must never drop an item on a 4xx; park it with a visible message.

## Acceptance

- Airplane mode: capture from the launcher, kill the app, reopen → the item is still there.
- Share a link from Chrome → the capture sheet opens prefilled.
- Record a Bangla sentence → it uploads, transcribes, and becomes searchable (host reachable).
- APK builds; record the result in §10.
