# Device acceptance — one script, three devices

*Segment 27.4. This is the document the conductor fills at the end of the
wave: run the commands, tick the boxes, record the evidence. The automated
half is `scripts/device-acceptance.mjs`; the manual half is the behaviour no
script can honestly see.*

The host is the truth on every device. A device that cannot reach the host
shows the outbox badge and queues captures — it never shows stale data,
because there is no cache (design §5.1; there is deliberately no service
worker).

## The automated matrix

`node scripts/device-acceptance.mjs` runs this table against `--base` and
exits non-zero on a FAIL. A missing owner setup (no embedding provider,
Google not connected) is SKIP, not FAIL.

| id | check | expect |
| --- | --- | --- |
| `entries` | `GET /api/waffle/entries?limit=1` | 200 |
| `tasks` | `GET /api/waffle/tasks?limit=1` | 200 |
| `projects` | `GET /api/waffle/projects` | 200 |
| `labels` | `GET /api/waffle/labels` | 200 |
| `views` | `GET /api/waffle/views` | 200 |
| `schedule` | `GET /api/waffle/schedule?from=<now>&to=<now+7d>` | 200 |
| `notifications` | `GET /api/waffle/notifications?since=<epoch instant>` | 200 |
| `ml-status` | `GET /api/waffle/ml/status` *(optional — models)* | 200 |
| `academic-courses` | `GET /api/waffle/academic/courses` | 200 |
| `insights` | `GET /api/waffle/insights` | 200 |
| `calendar-status` | `GET /api/waffle/calendar/status` *(optional — Google)* | 200 |
| `search-keyword-arabic` | `GET /api/waffle/search?q=كتاب` | 200 |
| `search-meaning` | `GET /api/waffle/search?q=buku&mode=meaning` | 200 |
| `remote-access-host-only` | `GET /api/remote-access` (forwarded mark) | **404** — the ledger never leaves the host |
| `write-probe` *(only with `--write-probe`)* | one entry + one task (with a due date) + one reminder, each read back | 3 rows + read-backs |

`--write-probe` creates exactly three rows stamped
`waffle-acceptance-<epoch>` and prints their ids for hand cleanup. **The
script never deletes anything.**

## Command lines

The AppImage is the host and it runs on this machine only. The proof is
therefore the host's loopback door, `http://127.0.0.1:3081`, run on the same
machine that runs the app. No remote shell and no host env file are involved.

Authentication: the remote listener (`http://127.0.0.1:3081`, and any LAN/
Tailscale address) authenticates **paired devices only** — pass the device's
token with `--cookie <lh_device>` (the cookie value, as a browser sends it) or
`--bearer <device-token>`. The script then presents it exactly as the device
would. The host's per-launch desktop capability (`LH_DESKTOP_API_SECRET`,
sent by `--secret` as `x-learnharness-desktop`, the header
`src/server/desktop-access.ts` gates every `/api/*` route on) is **refused by
the listener by design** — use `--secret` only against the laptop's own local
Next port (3080), where the desktop server runs.

A token is minted by `POST /api/pair` (or Settings → Devices); see
`docs/host-setup.md`.

```bash
# Host — the local Next port (the desktop secret opens it)
node scripts/device-acceptance.mjs --base http://127.0.0.1:3080 \
  --secret "$LH_DESKTOP_API_SECRET" --read-only

# Host — the deployment proof through the real listener (paired device)
node scripts/device-acceptance.mjs --base http://127.0.0.1:3081 \
  --cookie "<lh_device value>" --read-only

# Host — the write probe (three rows, ids printed for hand cleanup)
node scripts/device-acceptance.mjs --base http://127.0.0.1:3081 \
  --bearer "<device token>" --write-probe

# Phone — the device pass (install, grants, launch, screenshot, shade read,
# share intent, airplane toggle). The HTTP matrix row is the host-loopback run
# above; the phone's own proof is the manual half plus this device pass.
node scripts/device-acceptance.mjs --base http://127.0.0.1:3081 \
  --cookie "<lh_device value>" --write-probe --adb <serial>
```

A revoked device's token 401s on its next request — no restart.

The device pass needs `dist-mobile/*.apk` and `adb` on PATH (ZCODE-KIT §5).
A missing device is SKIP, never FAIL.

## The manual half

Scripted checks prove the surfaces answer; these prove the devices feel
like the owner's devices. One line each, to be ticked and dated by the
conductor.

- [ ] **Notification rings on the phone** — with `--write-probe` the probe
  reminder fires ~60 s in; the shade shows the Waffle notification and the
  device sounds/vibrates (exact alarm granted by the device pass).
- [ ] **Share sheet on the phone** — share any text from another app →
  Waffle; the capture sheet opens with the text parked, and the save lands
  in the Inbox on the host.
- [ ] **Voice on the phone** — hold the capture sheet's mic, speak, stop;
  the transcript lands in the prose box and saves.
- [ ] **Widget on the phone** — the home-screen widget's capture button
  opens the capture sheet; a capture saved offline queues in the outbox.
- [ ] **Geofence** (if a location reminder is armed) — entering the place
  fires the notification; outside it, nothing.
- [ ] **Camera** — the capture sheet's photo button opens the camera; the
  attachment lands in the entry drawer's strip after upload.
- [ ] **Offline queue** — airplane mode ON, capture one item, see the outbox
  badge count it; airplane OFF, the badge drains and the entry is on the
  host (the device pass runs this through the share intent).
- [ ] **Tablet rotation** — 1848×2960 portrait and 2960×1848 landscape: no
  horizontal page scroll; the sidebar docks in landscape, collapses to the
  icon rail in portrait; the capture sheet stays usable with the keyboard
  open (80dvh, scrolls internally).
- [ ] **Tablet installs the app** — Chrome on the host origin offers
  ⋮ → "Install app"; the installed app opens standalone (no URL bar) and
  still loads data (manifest §27.2; the pairing page says so after pairing).

## Record

Automated results from the 2026-11-02 finish run:

- **Host loopback** — `14 pass · 0 fail · 0 skip`, exit 0. This is the deployed
  build with an embedding provider configured; `ml-status` and
  `calendar-status` both passed (status route 200 — the calendar check is 200
  whether or not Google is connected, so it does not mask Q-001).
- **Scratch instance** (same machine, separate data dir) — `14 pass · 0 fail`
  read-only and `15 pass · 0 fail` with `--write-probe` (segment 27.4's own
  evidence, before the merge).
- **Through the listener from a device** — every check 401 `device not
  paired` without the device's own session; expected, not a defect (see
  Command lines).
- Language probes on the host: entry `01M6E8EPJS4F4SC0XNPA` (`كِتَابٌ`) found by
  `كتاب`; entry `01M6E8EPKFT6WVXXB2FT` (`membaca buku teks`) found by
  `membaca`; meaning-mode `semanticAvailable:true`; English "reading a book"
  returns the Malay entry first and the Arabic second. The probe entries are
  left in place for the owner; the ids are recorded here for cleanup.

| device | date | matrix | manual | evidence |
| --- | --- | --- | --- | --- |
| Host (scratch data dir) | 2026-11-02 | 14/14 (scratch) | pending — open the AppImage | agent's live run; AppImage built, not yet opened by the owner |
| Host (live) | 2026-11-02 | 14/14 | n/a | on-host loopback command above |
| Phone | pending | — | pending | signed APK `b66028f5…` ready; no device attached to adb |
| Tablet | pending | — | pending | PWA live on the host origin; install is Chrome's |

## Record — 2026-11-03, the owner round (phone on cable)

- **Phone**: Vivo V2405A (X200 Pro), serial `10AF8X0PB7006RF`, USB debugging authorized.
- **APK**: `LearnHarnessWaffle-0.3.8-waffle.0-android.apk` (Nov 2 build) installed over the
  Nov 1 install (`adb install -r`, Success); `POST_NOTIFICATIONS` granted, exact-alarm
  appop allowed, battery whitelist added. App launches.
- **Pairing FIXED on the record**: the phone had **never paired** — the shell page sat on an
  empty host field (the ledger had only two stray test entries). Entered
  `http://100.124.202.57:3081/?key=<pairingToken>` on the shell, Connect → paired and
  navigated. The host ledger now carries the phone as a live device.
- **Host loopback matrix**: `14 pass · 0 fail · 0 skip` (re-run after the owner-round deploy).
- **Sidebar complaints verified on-device by screenshots**: the icon rail shows the
  **hamburger at the top** ("Open sidebar"); tapping it opens the full sidebar (with the new
  Projects block + its own +); the top-right collapse control closes it back to the rail; a
  second tap on the hamburger reopens it. Open → close → reopen cycle proven.
- Manual half (owner, on the phone): notification ring on a due reminder, share sheet,
  voice capture, widget/tile, offline queue drain, camera.
