# Segment 21 — Hardening

status: done
commits: 41a5f0b, fe932ff, 29715ce, 4b28ba3, a6ca49f
gates: tsc=0 eslint=0 tests=3683/3683
evidence: next build + smoke-provider + build-server + smoke-server + electron-builder all exit 0; AppImage 200,257,519 B, sha256 ca4c3ce1d82f00b28f30bae3c2b09f25dc5a044112722104873314cf55f5e94d, --appimage-extract exit 0; full suite 3683/3683 in 203 s

## Tasks

- [x] 21.1 Backup/restore drill
- [x] 21.2 Docs + deviations
- [x] 21.3 Final artifacts

## Notes

### 21.1 — backup/restore drill (host `100.124.202.57`, 2026-11-02 ≈00:04–00:08 Asia/Kuala_Lumpur)

Host state at drill start: `waffle-host` active since 22:01 +06, `waffle-ml` enabled but
inactive (the app spawns its own `worker.ts` child inside the host cgroup), 2 entries, no
media, no tasks, models absent (`embed`/`whisper`/`ocr` = `missing`, `needsDownload: true`).
The ERP (`erp-db` container + uvicorn) ran throughout; nothing outside the `waffle-*` unit was
touched.

Probe data was created **through the API** (loopback + `x-learnharness-desktop`; the secret was
read from `~/.config/waffle/waffle-host.env` inside the shell and never printed):

- entry `01M6BXN5EP2CF0AXKPD3` — "waffle drill 21 backup restore probe orangutan 1793549047"
- 68-byte 1×1 PNG media `01M6BXN5G50NY5S9JC7C` attached to that entry
- task `01M6BXN5H17X4SW5YCB0` — "waffle drill 21 reminder 1793549047", priority 1 (P1 is exempt
  from the 23:00–07:00 quiet window, which was active at drill time), due 00:14 KL
- reminder `01M6BXN5J584J4ARTT3D` — absolute, trigger `16:06:37Z`; task creation also auto-added
  its relative `-30 min` reminder `01M6BXN5H1NQ3DHEA3QX`, already due at creation.

Snapshot (installed helper): `~/.local/share/waffle/runtime/node/bin/node
~/.local/share/waffle/bin/backup.mjs` → `data/backups/2026-11-02/` in **97 ms**; `waffle.db`
372,736 bytes (3 entries), 4 files (db + `media/2026/11/<id>.png` + `settings.json` +
`remote-access.json`), 392 KB total, `PRAGMA integrity_check` = `ok`.

Restore into a clean directory: `mktemp -d /tmp/waffle-drill-XXXXXX` → `cp -a <snapshot>/.`
took **46 ms**. In that *scratch copy only*, `settings.json.remoteAccess.enabled` was set false
so the second instance could not fight the host for `100.124.202.57:3081` (a bind failure there
leaves `applyRemoteAccessFromSettings()` unresolved; see "Known issues"). Boot:
`LH_DATA_DIR=<clean> PORT=3091 HOSTNAME=127.0.0.1 NODE_ENV=production <runtime node>
~/.local/share/waffle/app/server.js` → first authenticated API response in **627 ms**. Verified
on the restored instance: 3 entries (same ids), media GET returned `image/png`, 68 bytes,
sha256 `041934115da5ef88f27b52d001e12f00e4394fe7ea732b15ff2b93263064c61a` (identical to the live
file), keyword search `q=orangutan` → 1 entry hit, task + its 2 reminders restored, relative
reminder's fired history preserved (`last_fired_at 16:04:08.142Z`, `fire_count 1`), absolute
reminder fired at `16:06:47.927Z` for logical `16:06:37Z` → a second notification row. The
scratch instance was also restarted with `WAFFLE_ML_FAKE=1` and `POST
/api/waffle/ml/reindex` → `{count:4}`; two queue ticks later `GET
/api/waffle/search?q=orangutan&mode=meaning` returned 4 hits (`semanticAvailable:true`).
Real-model embeddings remain unprovisioned on the host, so the production semantic path was
verified to degrade to `semanticAvailable:false` and 0 hits, not to throw; real-model
verification is deferred to the post-W12 provisioning step.

In-place restore on the host (same snapshot): `systemctl --user stop waffle-host` **36 ms**;
safety copies of the pre-restore db/WAL/settings/remote-access/media to
`/tmp/waffle-pre-restore-1793549250/`; replace `waffle.db` (remove stale `-wal`/`-shm`) and
`media/`, restore the two JSON stores, `PRAGMA integrity_check` = `ok` (3 entries, 1
notification, relative fired / absolute pending), then `systemctl --user start waffle-host` →
first authenticated API response in **769 ms** (replace step 35 ms; total stop→serving 873 ms).
Post-restore: 3 entries, media served (same sha256), keyword search 1 hit, the absolute reminder
re-fired at `16:07:46.070Z` (logical `16:06:37Z`, notification count 2), the tailnet listener
answered 200 on `http://100.124.202.57:3081/`, and the ERP's `erp-db` stayed at **112.6 MiB /
0.00 % CPU** (`free -m` used 4570 → 4540 MB; loadavg 0.01).

No defect was exposed in a shipped module, so 21.1 changed no source file. The drill did expose
two operational notes for the runbook: (1) a scratch copy must disable `remoteAccess` in its own
`settings.json` or the listener bind error stalls instrumentation before the scheduler starts;
(2) `systemctl --user stop waffle-host` leaves the unit in state `failed` (SIGTERM is recorded
as a signal exit) even though `start` immediately returns it to `active` — cosmetic, not a
drill failure.

### 21.2 — docs and deviations (committed `fe932ff`)

`README.md`, `docs/architecture.md`, `HANDOFF.md` and `docs/host-setup.md` were written in the
docs commit; the six deviation rows (39–44) live in this file for the merge to append. Verified
against the committed tree; not rewritten in this run.

### 21.3 — final artifacts (2026-11-02 ≈20:44–21:00 Asia/Kuala_Lumpur)

Built in this worktree with the brief's exact command:

    rm -rf dist .next/standalone &&
    node node_modules/tsx/dist/cli.mjs node_modules/next/dist/bin/next build &&
    node scripts/smoke-provider-runtime.mjs && node scripts/build-server.mjs &&
    node scripts/smoke-server.mjs &&
    node node_modules/electron-builder/cli.js --linux --x64 --publish never

All five steps exited 0: Next build; provider-runtime smoke (1163 modules confined, zero network
attempts); server payload build; packaged-server smoke (`/`, `/api/graph`, `/api/models`,
`/api/settings` all 200); electron-builder 26.16.1. Artifact:
`dist/LearnHarnessWaffle-0.3.8-waffle.0-x86_64.AppImage` — **200,257,519 bytes**, 2026-11-02
20:59, sha256 `ca4c3ce1d82f00b28f30bae3c2b09f25dc5a044112722104873314cf55f5e94d`.
`--appimage-extract` exits 0, `AppRun` is executable, `resources/app.asar` is 2,511,124 bytes.
The deb was rebuilt too (156,611,064 bytes). The first build (20:44) was discarded and rebuilt
once after the embedding fix below, so the shipped artifact contains it. **The APK is explicitly
deferred to the Android waves (18–20).**

Two defects were exposed by the artifact/model step and fixed here:

1. **Provisioning could never find the embedding model.** transformers.js 4.3.2 maps
   `dtype: "q8"` to `onnx/model_quantized.onnx`; `intfloat/multilingual-e5-small` publishes only
   `model.onnx` (fp32), `model_O4.onnx` and `model_qint8_avx512_vnni.onnx`. The host answered
   `{"error":"Could not locate file: …/onnx/model_quantized.onnx"}`. The dtype is now
   `EMBED_DTYPE = "fp32"` in `model-files.ts` (whisper keeps q8 — `Xenova/whisper-base` does
   publish the quantized files), and a source-guard test pins both. Commit `4b28ba3`;
   deviation 45.
2. **Two route suites were time bombs.** `waffle-task-routes.test.ts` hard-coded a Nov-2026 due
   date and expected the next day; once the real clock passed it, `nextOccurrence` returned the
   following day (and a future-dated series correctly does not advance at all).
   `gcal-sync.test.ts` stamped updates at Nov-2026 times that are now *before* the task's
   creation, so the push correctly classified them stale. Commit `29715ce` future-dates the fixed
   data and derives the recurrence expectation from the response; the gcal update stamps are
   relative to `now`. Three repeats of `gcal-sync.test.ts` were green after the change.

Full suite afterwards: **3683/3683** (203 s), `tsc` 0, `eslint` 0.

Live check of the fix on this laptop (2026-11-02 ≈21:00): `pipeline("feature-extraction",
"intfloat/multilingual-e5-small", { dtype: "fp32" })` downloaded 465 MB into a scratch cache in
**55 s** and returned `dims [2,384]`, L2 norm **1.0000** for the two probe strings
(`membaca buku`, `كتاب`). No network is attempted after the download; the host still needs the
fixed build (phase C) before its own provision route can succeed.

## Blocked
(nothing)

## Deviations

This segment took no implementation decision of its own. It requests the `docs/waffle.md` rows
that the already-shipped Waffle Core decisions never got (ids 39–44; `docs/waffle.md` is
merge-owned, so they live here for the merge to append). No Kotlin/Gradle change was taken in
this app-side run — the Android waves (18–20) own `mobile/` and its docs.

<!-- WAVE:DEVIATION
id: 39
decision: Waffle Core keeps its record in one SQLite database (`data/waffle.db`, `node:sqlite`, WAL, one writer) with a full backup/restore path, instead of upstream's plain JSON/JSONL ledgers.
reasoning: Design §5.1 approach A needs one truth and atomic multi-row writes (task + reminders + notification + activity), which per-store JSON ledgers cannot give; FTS5 and `VACUUM INTO` also come from the same file. Node 26, Electron 44 and the host's Node 22 all bundle FTS5, so there is no native SQLite dependency and no Electron rebuild.
when: 2026-11-01
-->

<!-- WAVE:DEVIATION
id: 40
decision: The Next server binds only `127.0.0.1`; every other device reaches it through one authenticated reverse listener on a single private interface, and the AppImage stays single-machine with its own data directory and no listener.
reasoning: Design §6.2/A9: one writer and one browser door. `proxy.ts` gates every `/api/*` route, and a second door (or a second writer against the host data dir) is exactly the second truth the design forbids. The listener authenticates device tokens, serves `POST /api/pair` as the only unauthenticated API door, forwards the host's desktop capability secret after authentication, and strips any inbound value.
when: 2026-11-01
-->

<!-- WAVE:DEVIATION
id: 41
decision: OCR, sentence embeddings and speech transcription run locally through a separate ML worker process over a unix socket, with models provisioned on demand into `data/models/`; cloud assist is a separately budgeted tier, never the default.
reasoning: Design §10: notes, photos and voice must stay on the machine unless the owner enables cloud assist, and the host process must not import `onnxruntime` while sharing the ASUS TUF with the ERP. The worker never opens the database, its calls are durable one-at-a-time `ml_jobs`, and `WAFFLE_ML_FAKE=1` keeps the whole path testable without a model download.
when: 2026-11-01
-->

<!-- WAVE:DEVIATION
id: 42
decision: Google Calendar is an app-created secondary "Waffle" calendar reached with one owner-supplied Google service-account JSON key, mirrored locally, with failures kept as states rather than throws.
reasoning: Design §9: no OAuth client or consent screen and no expiring refresh token, so the headless host can mirror reminders without an interactive login. The key material never leaves the owner's file (only its path is stored), and push/pull is coalesced so a burst of task writes cannot storm Google.
when: 2026-11-01
-->

<!-- WAVE:DEVIATION
id: 43
decision: The host writes reminder fires to a `notifications` outbox and shows no OS notification; only the paired phone renders and rings them, pulling `/api/waffle/notifications?since=` and acking actions.
reasoning: Owner ruling A7 names the Vivo X200 Pro as the only notification device, and design §11.3 assigns local alarms and rendering to the APK. Host/tablet OS banners would duplicate the same reminder on devices the owner did not ask to ring, and would desync the one notification truth the outbox represents.
when: 2026-11-01
-->

<!-- WAVE:DEVIATION
id: 44
decision: The Linux x64 AppImage is rebuilt from the fork but stays single-machine mode (its own data directory and Electron window, no remote listener); the ASUS TUF user-space service is the one multi-device host, and the artifact keeps the `LearnHarnessWaffle-<version>-…` naming with in-app updates dormant.
reasoning: Design §6.2/A9 and owner decision D-007: two writers against one data directory is the failure the whole design avoids, and the release verifier pins the fork's artifact shape. The AppImage is the offline/desktop deployment; `docs/host-setup.md` is the multi-device runbook, and pointing the AppImage at the host's data directory is explicitly forbidden.
when: 2026-11-02
-->

<!-- WAVE:DEVIATION
id: 45
decision: The embedding pipeline loads `intfloat/multilingual-e5-small` as fp32 ONNX (`onnx/model.onnx`) instead of q8, because the pinned repo publishes no `onnx/model_quantized.onnx` for transformers.js to fetch.
reasoning: Design §10.1 names "ONNX, q8" and ≈120 MB, but that file does not exist in the pinned repo; its only quantized variants are `model_O4.onnx` and `model_qint8_avx512_vnni.onnx`, which transformers.js 4.3.2 cannot address by dtype and which the AVX2-only host CPU (i7-12700H) would not be tuned for. fp32 is portable; it is ~470 MB, cached under `data/models/hf`, and loaded by the worker only on demand.
when: 2026-11-02
-->
