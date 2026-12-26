# FINISH-REPORT — Waffle Core, 2026-11-02

**The build is finished on every surface that does not need the owner's hands.** Segments 21 and
27 are merged into `waffle/main`; the Android segments 19 and 20 are committed on `mobile/main`;
the host runs the merged build with all three model families installed; the Arabic, Malay and
cross-lingual search paths are proven live; both artifacts are built and hashed. What remains is
the device acceptance in `docs/device-acceptance.md` — installing on the phone/tablet, pairing, and
the manual checks only the owner can judge.

---

## 1. What is proven, with the command and the number

| Claim | Proof |
|---|---|
| The app tree is green | `node node_modules/typescript/bin/tsc --noEmit` → 0; `node node_modules/eslint/bin/eslint.js .` → 0; `NODE_ENV=test node node_modules/tsx/dist/cli.mjs --test tests/*.test.ts tests/*.test.tsx` → **3719/3719** (162 s) at `waffle/main` `41a077c` |
| The post-acceptance fixes are green | `tsc` 0, `eslint` 0, suite **3720/3720** (167 s) — the 64 MB import limit, JSON upload errors and the phone rail fix |
| W12 merged (21 hardening) | `_wave.mjs finish W12` → suite **3683/3683**, 7 deviation rows appended (39–45) |
| W13 merged (27 device parity) | `_wave.mjs finish W13` → suite **3719/3719**, deviation 39 auto-renumbered to 46 |
| Mobile is green | `cd mobile && node --test tests` → **63/63** (518 ms) at `1209b61` |
| The host runs the merged build | `node scripts/host/upgrade.mjs` exit 0: Next build, payload build, worker assembled + pinged (84 MB fake RSS), rsync, `systemctl --user restart`, migrations applied, listener served the pairing page |
| All models are installed on the host | `POST /api/waffle/ml/provision` → `{"embed":"ready","whisper":"ready","ocr":"ready","needsDownload":false}`; `data/models` **557 MB** (`embed.ready`, `whisper.ready`, `tessdata/{eng,ara,msa}`) |
| Arabic survives harakat differences | entry `01M6E8EPJS4F4SC0XNPA` titled `كِتَابٌ`; `search?q=كتاب&mode=keyword` returns it first (`كتاب` typed without harakat) |
| Malay is searchable | entry `01M6E8EPKFT6WVXXB2FT` `membaca buku teks`; `search?q=membaca&mode=keyword` returns it |
| Meaning search is live and cross-lingual | `search?q=كتاب&mode=meaning` → `semanticAvailable:true`, the Arabic entry first (0.909); `search?q=reading a book&mode=meaning` → the Malay entry first (0.881), the Arabic entry second |
| The host passes the acceptance matrix | `device-acceptance.mjs --base http://127.0.0.1:3081 --read-only` **on the host** → **14 pass · 0 fail · 0 skip** |
| The PWA ships | `http://127.0.0.1:3081/manifest.webmanifest` → 200 `application/manifest+json`, 543 B, `display: standalone`, `#141414`; `icons/icon-192/512/maskable-512.png` → 200 |
| The listener keeps the device ledger host-only | matrix check `remote-access-host-only` → **404** through the listener |
| The APK is a real, signed release | 5,724,178 B, sha256 `b66028f5…`; `apksigner` → `CN=LearnHarness Waffle` (the same cert as the Oct-28 APK, so it updates in place); `aapt2` shows `Alarms`, `BootReceiver`, `Geofences`, `MainActivity`, the SEND intent-filter, `widget.WidgetReceiver` + `APPWIDGET_UPDATE`, `tile.CaptureTileService` + `QS_TILE`, and `POST_NOTIFICATIONS`/`SCHEDULE_EXACT_ALARM`/`RECEIVE_BOOT_COMPLETED`/`RECORD_AUDIO`/`ACCESS_FINE_LOCATION`/`ACCESS_BACKGROUND_LOCATION` |
| The AppImage is rebuilt from the final code | **229,074,569 B, 2026-11-02 22:42, sha256 `0b802444…`** (the post-acceptance build with the 64 MB import limit and the phone rail fix; `--appimage-extract` exit 0, `AppRun` executable, `app.asar` 2,511,124 B) |
| The embedding fix is real, not assumed | on this laptop: `pipeline("feature-extraction", "intfloat/multilingual-e5-small", {dtype:"fp32"})` downloaded 465 MB in 55 s and returned `dims [2,384]`, L2 norm 1.0000 |

## 2. Host budget (measured after the upgrade, models installed)

| Measure | Value |
|---|---|
| `next-server` RSS | **163 MB** |
| ML worker RSS (fp32 embedder loaded, just after a search) | **1,291,588 KB ≈ 1.23 GB** at 26 % CPU |
| App + worker | **≈ 1.39 GB** — under the 1.5 GB ceiling, but close |
| `erp-db` | **112.7 MiB**, 0.01 % CPU — unchanged |
| Host | 15.6 GB total, 9.96 GB available, load 1.92 during the search burst |
| Idle unload | the worker is killed after 10 idle minutes by design; the 1.23 GB is a loaded-state number |

The fp32 embedder costs ~4× the memory the design's q8 line implied. It stays inside the stated
budget and only exists while a semantic query has loaded it; `docs/waffle.md` row 45 records why
fp32 was chosen (the pinned repo ships no file transformers.js can address as q8).

## 3. Devices

| Device | Artifact | Installed | Paired / seen | Evidence |
|---|---|---|---|---|
| **Host (ASUS TUF)** | merged build via `upgrade.mjs` | yes | n/a | matrix 14/14 on loopback; PWA 200; models ready |
| **Laptop** | `dist/LearnHarnessWaffle-0.3.8-waffle.0-x86_64.AppImage` | built, extracted | n/a (single-machine) | sha256 above; the file is the final build |
| **Phone (Vivo X200 Pro)** | `dist-mobile/LearnHarnessWaffle-0.3.8-waffle.0-android.apk` | **pending — owner** | **pending** | APK verified signed and complete; no device attached to adb |
| **Tablet (Galaxy Tab S9 Ultra)** | PWA from `http://100.124.202.57:3081/` (or the same APK) | **pending — owner** | **pending** | manifest + icons live; install prompt is Chrome's own |

## 4. What is deferred, and the exact resume step

1. **Owner device acceptance.** Install the phone/tablet APK (or Chrome → host URL → ⋮ → "Install
   app" on the tablet), pair, and fill the manual table in `docs/device-acceptance.md`. Resume:
   `node scripts/device-acceptance.mjs --base http://100.124.202.57:3081 --write-probe --adb <serial>`
   with the phone on the cable (`bash scripts/adb-doctor.sh` first; the doctor prints the udev line
   if the device shows `no permissions`).
2. **Google Calendar (Q-001).** No service-account key is known to the host. Resume:
   `POST /api/waffle/calendar` with `{keyPath}` on host loopback, then create a task with a due
   date and check one event appears and a remote edit returns on the next poll.
3. **Full-reboot acceptance.** The host has 25 days of uptime; `Linger=yes` and enabled units are
   proven, a real reboot is not. Resume: `sudo reboot`, then
   `systemctl --user is-active waffle-host` = `active` and a loopback `GET /api/waffle/entries` = 200.
4. **On-device Android checks** (notification ring + actions, share sheet prefill, Bangla voice →
   transcript → search, widget tap, geofence arrival, offline queue survival, 5-minute cap, camera).
   Exact steps are in `mobile/README.md` §"On-device acceptance" and segment 19/20 Notes.
5. **Tablet rotation and keyboard** at 1848×2960 / 2960×1848. The layout work is merged and unit-
   tested (`tests/waffle-tablet.test.tsx`); only the physical check is pending.
6. **Optional:** `sudo tailscale set --operator=waffle` if the owner wants Tailscale Serve; not
   needed for Waffle.

## 5. Timings and artifacts

| Item | Number |
|---|---|
| AppImage build (each pass) | ~7 min (first 20:44, rebuilt 20:59 after the embed fix) |
| `upgrade.mjs` (build → rsync → restart → health) | ~9 min |
| Model provisioning on the host (465 MB embed + whisper + tessdata) | ~6 min; 557 MB final |
| APK `assembleRelease` | 2 min 24 s |
| Full app suite | 203 s (W12), ~4 min (W13), 162 s (final) |
| Mobile suite | 0.52 s |
| Artifact hashes | AppImage `0b802444c1ff36da413fba55a3f1373ad7094f82fe1298a34aa7ce63f8c2b75a`; deb 171,945,504 B; APK `b66028f5f23cbcb9895c133f2431cb5e7cddfc72c5ee8c0f35d3e0e3dba3c801` |
| Deviations | rows 39–48 in `docs/waffle.md` (39–46 from W12/W13, 47–48 from Android 20) |

## 6. Models used (per track)

- **A1 (segment 21, AppImage + gates):** run **inline by the conductor** on the session model
  (`deepseek/deepseek-flash`). It was not dispatched through the workflow-agent path because that
  path requires an interactive confirmation an unattended run cannot give; the prompt's fallback
  explicitly allows inline. **GLM was not used for A1.** No GLM quota errors occurred — GLM was
  never attempted.
- **A2 (segment 27):** plain `Agent`; the owner **changed the subagent providers mid-run** and both
  running agents were stopped and relaunched on the new provider at the owner's request (the
  segment had committed 27.1 and its progress file; the relaunch resumed, it did not restart).
  Subsequent commits: 27.1–27.4.
- **A3 (segment 19) and B3 (segment 20):** plain `Agent` in `mobile/`, same mid-run provider switch
  and relaunch. No model failures or quota errors were observed.
- **One attempt per task**, no retries after a failure (none were needed). The three tracks ran
  concurrently at first, then two at a time under the 7 GB laptop ceiling.

## 7. Defects found and fixed during the finish

1. **The embedding model could never be provisioned.** transformers.js 4.3.2 maps `dtype:"q8"` to
   `onnx/model_quantized.onnx`; the pinned `intfloat/multilingual-e5-small` publishes only
   `model.onnx` (fp32), `model_O4.onnx` and `model_qint8_avx512_vnni.onnx`. The host's provision
   route answered `{"error":"Could not locate file: …/onnx/model_quantized.onnx"}`. Fixed with a
   named `EMBED_DTYPE = "fp32"` (whisper keeps q8; its repo does publish the quantized files) and
   a source-guard test. Commits `4b28ba3` on seg-21; deviation 45.
2. **Two route suites were wall-clock time bombs.** `waffle-task-routes.test.ts` hard-coded a
   Nov-2026 due date and expected "next day"; once the real clock passed it, the recurrence
   correctly returned the following day (and a future-dated series correctly does not advance).
   `gcal-sync.test.ts` stamped updates before the task's creation, which the push correctly
   classified stale. Both fixed by future-dating the fixed data / deriving the expectation from
   the response and using relative update stamps. Commit `29715ce`; three repeats green.
3. **A harness wart, not a product bug:** removing a merged worktree while the shell's cwd was
   inside it makes every later spawn fail (`spawn /usr/sbin/zsh ENOENT`). Recreating the directory
   and `cd`-ing out fixes it. Not relevant to the product; noted so the next run does the `cd`
   before `finish`.

## 8. Honest caveats

- The listener **rejects unauthenticated callers by design**: running the acceptance script from the
  laptop against `http://100.124.202.57:3081` returns 401 until a device is paired. The matrix was
  therefore run on the host's loopback (the desktop door) and passes 14/14.
- The AppImage was built three times; only the **last** artifact (22:42, which contains the
  embed fix and the two post-acceptance fixes) is in `app/dist`. The earlier ones were discarded.
- Segment 18 remains `blocked` in its file: its code is complete and compiled, but its acceptance is
  the owner's on-device check, same as segment 19/20.
- The `waffle-ml` systemd unit is still enabled-but-inactive; the app spawns its own worker in the
  host unit's cgroup. Unchanged from segment 17/08 and harmless.

## 9. Post-acceptance defects (owner test 2026-11-02 ~22:30, fixed the same night)

**1. Every real PDF import failed — Next 16 truncated the upload at 10 MB.** The owner's Bahasa
Melayu decks are 7–36 MB. `next.config.ts` had no `proxyClientMaxBodySize`, so Next cloned only
the first 10 MB of the multipart body; `request.formData()` then threw "expected boundary after
body", the route answered an **empty 500**, and the UI's JSON parse failed into "Invalid import
response". Reproduced against a scratch packaged server: 23,782,175 B → `500`, empty body.
Fixed by `experimental.proxyClientMaxBodySize: "64mb"`, a `try/catch` around `formData()` that
returns JSON (`413` for a transport-sized body, `400` otherwise), and a client message that names
the HTTP status instead of the generic text. Verified on the new build: the 23,782,175 B deck →
**200 JSON in 3.2 s**, the 36,560,903 B deck → **200 JSON in 0.78 s** (both reached the pipeline;
the scratch instance has no model, which it reported cleanly as `models_not_configured`). Pinned
by `tests/import-body-limit.test.ts`.

**2. The extraction log's 401 was a stale runtime key, not the key itself.** The ZAI key in the
AppImage's `auth.json` answers **200** on all three endpoints (`api.z.ai/api/coding/paas/v4`,
`api.z.ai/api/paas/v4`, with `glm-5.3-flash` and `glm-4.6`); `auth.json` was rewritten at 22:32,
after the 22:30 failures. Restarting the AppImage loads the current key. If the provider still
refuses, the pipeline's own error now reaches the UI through the fixed import response.

**3. The phone's sidebar could not be reopened and its close control was clipped.** The rail's
only "open sessions" toggle sat at the bottom of a `100dvh` column — under the gesture bar — and
the sidebar had no safe-area insets despite the PWA's `viewport-fit=cover`. Fixed: the rail and
the sidebar body get `env(safe-area-inset-top/bottom)`; the "Open sidebar" hamburger now sits at
the **top** of the rail; the close and open controls are 44 px on coarse pointers
(`pointer-coarse:size-11`). Pinned by `tests/waffle-tablet.test.tsx` (10/10). Deployed to the
host; the deployed chunks contain `safe-area-inset-top` and `Open sidebar`, and the acceptance
matrix still passes 14/14.

## §10 — The owner round (2026-11-03, commit 187d32e)

Six owner reports + one follow-up ask, all fixed in one wave and deployed to
both the AppImage and the host. Gates: tsc 0, eslint 0, **3744/3744**.

| # | Owner report | Root cause | Fix |
|---|---|---|---|
| 1 | "Can't tell if I'm connected to the ASUS machine" | Settings → Remote devices was a list, not an answer | **Settings → Devices**: a live map — host card + one card per paired device, green = seen within 2 min (in-memory presence, then lastSeen), grey = offline; uptime + listener address on the host card; 10 s poll, visible-tab only; a credential-free `GET /api/health` (listener-allowlisted) and a host-only `/api/remote-access/probe` for checking another install by private address; pairing records the device kind from the User-Agent |
| 2 | "Too many documents and it just refuses" | one multipart request carried every file (body cap + provider burst) | **Import queue**: one file per request, in order, transient 503/429/network retries with backoff, per-file status panel with Retry/Dismiss/Clear; files may also arrive via a folder pick that preserves relative paths |
| 3 | "Adding PDFs manually is tedious — sync Documents/Uni" | nothing read the owner's disk | **Settings → Documents** (desktop only): `electron/folder-sync.cjs` imports new/changed files on startup + Sync now, one at a time, mtime+size signatures, subject = first folder under the root; browser gets an honest desktop-only note pointing at the folder picker |
| 4 | "Toggle by subject" | subjects didn't exist | **Subjects end to end**: `NotesSource.subject`, `snapshot.fileSubjects`, a **Subjects** popover on the graph (hide/show a folder's concepts; a cross-subject node stays while either side is on), and the import chooser's optional Subject field |
| 5 | "Project tab but no way to add/manage" | the route 404'd and the nav had no creator | **Projects are real**: the sidebar block fetches/counts/creates; `/projects/[id]` renames, archives (two-step cascade), adds tasks, lists open work in the drawer |
| 6 | "Walk me through the ML tab" | setup was a bare button | ML tab gained a 4-step setup list, worker RSS line, and a **Reindex embeddings** button; the walkthrough is `docs/ml-setup.md` |
| + | "Add a subject sort to the Depth anchor menu (3 options)" | depth modes were off/vertical/radial | **Fourth Depth anchor option "By subject (columns)"**: one column per subject (sorted, unnamed last), inference rows inside each column, loose nodes still band by subject (`tests/layout-subjects.test.ts`) |

**Defect found during this round:** the build trace swept the repo's `.git`
(25 MB of source history) into `.next/standalone` — into the first 2026-11-03
AppImage build AND onto the host via rsync. `scripts/build-server.mjs` now
strips `.git` beside `dist/` and `node_modules/electron`; both payloads were
cleaned and the host restarted. The shipped AppImage re-extracts clean: no
`.git`, "By subject" chunk present, server.js present.

**Artifacts:** AppImage `dist/LearnHarnessWaffle-0.3.8-waffle.0-x86_64.AppImage`
— 255,568,138 B, 2026-11-03 20:27, sha256
`2f55b28ae2131234b4b45a0437fa1431a188562d83e0d24e7a91c10ee8e519ad`. The
owner ruled the `.deb` out — AppImage only going forward
(`npx electron-builder --linux AppImage`).

**Host:** redeployed twice (14:5x, 20:1x) and restarted with
`LH_APP_VERSION=0.3.8-waffle.0` added to the unit (the probe's version line);
`/api/health` answers credential-free through the tailnet listener.

## §11 — The client round (2026-11-03 evening, commit chain after 187d32e)

The owner's four "why isn't it shared" questions had one root: the AppImage
was built as its own independent HOST. This round makes it a CLIENT of the
main machine while keeping the independence.

| Ask | Answer shipped |
|---|---|
| "ASUS should be the main machine" | **Client mode**: `userData/main-host.json {url, deviceToken}` → the window loads the ASUS host's app; no local server spawns. Host down → local fallback + amber badge. |
| "AppImage progress isn't on my phone" | The progress lived in the laptop's local data dir. It was **migrated to the host** (graph ledgers: 501 node lines / 131 chains / 28 sources → verified 564 nodes live on the host), and client mode sends all future work straight to the host. |
| "Phone has no API keys" | By design — keys live ONLY on the host; clients carry a device token, never keys. |
| "ML page downloading to the laptop?" | In client mode the ML page IS the host's (models stay on the ASUS; the laptop downloads nothing). The amber offline badge marks the only case where the local ML UI applies. |
| "Connect without Tailscale" | The listener can bind any private interface (Settings → Devices → Listener → Interface). Measured: laptop and ASUS sit on different subnets (192.168.100.x vs 192.168.1.x), so Tailscale is currently the only bridge; if the phone joins the ASUS's Wi-Fi, `http://192.168.1.82:3081` pairs with Tailscale off. Tailscale binding kept for now. |
| "Minimal background power on the phone" | The WebView's renderer process now suspends when the app is not visible (`RENDERER_PRIORITY_WHEN_VISIBLE`, API 29+). The shell has NO background timers — alerts ride the already-scheduled exact alarms. |
| "Group topics into subjects (chains menu)" | **Manual subject groups**: `/api/graph/subject-groups` CRUD over `data/graph/subject-groups.json`, merged into `snapshot.fileSubjects` (manual wins over folder-derived), managed in the graph's Subjects popover, and a **Subjects** toggle in the chains menu adds the tier above source groups. |
| "Rename to LH Waffle + fix the taskbar icon" | productName/executableName (`lhwaffle`)/artifactName (`LHWaffle-…`), Capacitor appName, shell page, window title. appId and the userData directory UNCHANGED (update-in-place + data continuity). Icon: `StartupWMClass: lhwaffle` in the desktop file, the BrowserWindow carries `build/icon.png`, Windows gets `setAppUserModelId`. Packaging pins re-derived in verify-release/desktop-platform tests. |

**Incidents this round:** revoking stale duplicate device ledger entries
also revoked the laptop's first sync credential — re-paired as
`laptop-sync` and rewrote `main-host.json`; the running client was relaunched
(the single-instance lock made the first relaunchs silently focus the old
window — kill by the mounted binary path, not the launcher script).

**Artifacts:** `dist/LHWaffle-0.3.8-waffle.0-x86_64.AppImage` — 256,371,116 B,
sha256 `ab78d2083919bd739437c6de99c48f0f051b6e2eba6162ed8314007262bc83d8`,
extracts clean, no `.git`. APK rebuilt in place (same versionName, same cert,
launcher label "LH Waffle", renderer suspend shipped) and installed on the
phone (Vivo accepted the USB-install prompt). Gates: tsc 0, eslint 0,
**3747/3747**.
