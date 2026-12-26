---
# SEGMENT 21 — Hardening, docs, artifacts

**Prompt id:** `21-hardening` · **Depends on:** 11–16, 22–26 · **Unblocks:** the Android waves
**Scope of this run:** app-side only. The APK and the mobile docs belong to the Android
waves (18–20); this segment does not build them.
**Estimated work:** ~90k tokens · **Plan:** "Segment 21"

## Why

Everything on the app side works; now make it survivable: prove the backup on the real host,
write the deviations, update the handoff, rebuild the AppImage. The host is **online** but
still runs the pre-W11 build: the finish conductor (`CONDUCTOR-FINISH.md`) upgrades it after this
segment merges. **Do not deploy from this segment** — build the artifact and stop.

## Your tasks

### 21.1 — backup/restore drill

- On the host: run `backup`, copy the snapshot to a clean directory, point a scratch
  `LH_DATA_DIR` at it, boot a second instance on a free port, and verify: the entry count,
  one media file renders, one embedding search returns, one task with a reminder still
  fires. (If the host has no entries yet, create one entry, one task and one photo through
  the API first, then drill them.)
- Then restore *in place* on the host (stop, replace, `PRAGMA integrity_check`, start) and
  verify the same.
- Record timings and the exact commands in your **segment file's `evidence:`** and Notes
  (the roll-up is merge-owned). Fix whatever the drill exposes in the owning module, with a
  test.

### 21.2 — docs and deviations

- `docs/waffle.md`: rows #16+ for every deviation actually taken (doors, SQLite, local
  models, Google, phone-only notifications, the AppImage's role, any Kotlin/Gradle change).
- `README.md`: the new surfaces and the host mode in one short section.
- `docs/architecture.md`: one new section describing `src/core/waffle`, `src/server/waffle`,
  the ML worker, and the door model.
- `HANDOFF.md`: rewrite "current state", "open threads", "known issues" for the new system;
  keep it as honest as the original.
- **Do not touch `mobile/README.md`** — the Android waves own it; leave the phone docs for
  segment 18.
- `docs/host-setup.md`: finish it from segment 17.

### 21.3 — final artifacts

- AppImage: `rm -rf dist .next/standalone && node node_modules/tsx/dist/cli.mjs
  node_modules/next/dist/bin/next build && node scripts/smoke-provider-runtime.mjs &&
  node scripts/build-server.mjs && node scripts/smoke-server.mjs &&
  node node_modules/electron-builder/cli.js --linux --x64 --publish never`.
- **Do not build the APK.** The Android waves (18–20) build it; this run is app-side only.
- Boot the AppImage (`--appimage-extract` verification is enough if there is no display) and
  record size, date and version in your segment file.
- Run the full gates one last time and record the counts.

## Pitfalls

- Do not change app behaviour in this segment; only docs, the drill, and build fixes.
- The host runs the ERP; the drill must not stop it. Use the waffle units only.
- `npm ci` after any dependency change needs `node node_modules/electron/install.js`.
- The AppImage build takes ~7 minutes; do not run it twice concurrently.
- Keep the fork's artifact naming (`LearnHarnessWaffle-<version>-…`); the release verifier
  tests expect it.
- Update the progress report's environment facts if anything changed.

## Acceptance

- Restore drill passes on the host and is recorded.
- Every deviation has a `waffle.md` row.
- The AppImage exists, extracts and boots; gates green.
- The APK is explicitly recorded as deferred to the Android waves.
