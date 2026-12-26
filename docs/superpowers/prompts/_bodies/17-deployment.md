---
# SEGMENT 17 — Host deployment and cutover

**Prompt id:** `17-deployment` · **Depends on:** 11, 12 · **Unblocks:** 18–21
**Estimated work:** ~80k tokens (plus an owner-gated live step) · **Plan:** "Segment 17"

## Why

The app must run on the ASUS TUF beside an ERP server, without sudo, and survive reboots.
This segment ships the deployment and proves it does not disturb the ERP.

## Read first

Design §6 (doors, deployment, limits). Facts already verified:

- `ssh waffle@100.124.202.57` works from this machine.
- Ubuntu 26.04, Node 22.23 system-wide, **sudo needs a password** → everything user-space.
- cgroup v2 with `cpu cpuset io memory`; `systemctl --user` works; `Linger=no`.
- ERP footprint at idle: `erp-db` (postgres) ≈113 MB, uvicorn ≈273 MB, ~0% CPU, load 0.27.

## Your tasks

### 17.1 — scripts and units (no host access)

**Create:** `scripts/host/install.mjs`, `scripts/host/upgrade.mjs`, `scripts/host/backup.mjs`,
`scripts/host/waffle-host.service`, `scripts/host/waffle-ml.service`,
`scripts/host/waffle-host.env.example`; `tests/host-scripts.test.ts`.

- `install --dry-run` prints every step and writes nothing; without the flag it is
  idempotent (re-running does not duplicate anything).
- It downloads a Node 26 tarball into `~/.local/share/waffle/runtime`, verifies the
  checksum, extracts, and records the version.
- `upgrade` builds here (`next build` + `scripts/build-server.mjs`), rsyncs `server/` + the
  client build to the host, runs migrations on start, restarts the unit, and prints the
  health URL.
- `backup` calls `runBackup` with `WAFFLE_BACKUP_DIR` (default `data/backups`).
- Units: `waffle-host.service` with `CPUQuota=250%`, `MemoryMax=3G`, `Nice=5`, `IOWeight=50`,
  `Restart=always`, `EnvironmentFile=%h/.config/waffle/waffle-host.env`;
  `waffle-ml.service` with `AllowedCPUs=12-19`, `CPUQuota=600%`, `MemoryMax=1500M`,
  `Nice=19`, `IOSchedulingClass=idle`. `After=network-online.target`.
- `.env.example`: `LH_DATA_DIR`, `LH_DESKTOP_API_SECRET` (generate 64+ chars),
  `WAFFLE_ML_DEVICE=cpu`, `PORT=3081`, `NODE_ENV=production`. Never a real secret in the
  repo.
- Tests: dry-run output, idempotency markers, unit-file contents (grep for the directives),
  and that no file under `~/.config/LearnHarness Waffle` is referenced as writable during
  install.
- **The standalone payload must carry the ML worker.** `src/server/waffle/ml/worker.ts` is a
  separate entry that `next build` does not trace; `scripts/build-server.mjs` assembles the
  server tree. The host tarball must include that file at its real import path, plus the
  three native packages (`onnxruntime-node`, `sharp`, `@huggingface/tokenizers`) and their
  `asarUnpack` equivalents. If it is missing, every `/api/waffle/ml/*` call 500s on the host
  and nothing else tells you why. Add a smoke step that imports the worker path from the
  assembled server.

### 17.2 — deploy and verify (owner gate)

**Create:** `docs/host-setup.md`; **modify** `README.md` only. Do **not** touch
`docs/waffle.md` (the wave merge appends deviations) and do **not** touch
`mobile/README.md` (segment 18 owns it). Put any deviation in your segment file's
`WAVE:DEVIATION` block instead.

1. **Ask the owner before touching the host.** Then `ssh waffle@100.124.202.57` and run
   `install --dry-run` first, then the real install.
2. Over SSH, `systemctl --user` needs the session bus:
   `export XDG_RUNTIME_DIR=/run/user/$(id -u)` (or prefix every call).
   `loginctl enable-linger waffle` (self-service; if polkit refuses, record the exact
   command for the owner), then `systemctl --user enable --now waffle-host waffle-ml`.
3. Set `LH_DATA_DIR` to a **fresh** directory on the host (the owner chose no migration):
   `/home/waffle/.config/LearnHarness Waffle/data`.
4. **Enable the browser door before you try to pair.** Factory settings ship
   `remoteAccess.enabled: false`, so the listener has not started and there is nothing to
   pair with. On the host's loopback, authenticated with the deployment's
   `LH_DESKTOP_API_SECRET`, `PUT /api/settings/remote` (or write the `remoteAccess` section
   in `settings.json` before first boot) with `enabled: true`, `port: 3081`, and
   `interfaceAddress: "100.124.202.57"`. The write starts the listener immediately. Then
   `GET /api/remote-access` over loopback returns the pairing token (it 404s through the
   listener, by design — do not try to read it from the remote side).
5. From this machine: pair with the host's pairing token, `GET /api/waffle/entries`, `POST`
   one capture, `GET /api/waffle/search` — all 200 with the cookie.
6. Prove the ERP is unaffected: before/after `free -m`, `docker stats --no-stream`,
   `cat /proc/loadavg`, `systemctl --user status waffle-host --no-pager`.
7. Record every number in your segment file's `evidence:` line (not the roll-up).
8. Optionally configure `tailscale serve` for HTTPS (needs the one-time root step); if it
   is refused, record that and rely on the native recorder for voice.

## Pitfalls

- No `sudo` calls in scripts. No `apt`. No system-wide installs.
- `Linger` is what makes user units start at boot; without it the host dies at logout.
- The `.env` file must be mode 600 and never committed.
- `rsync` must exclude `node_modules` (the server dir's needed modules live under
  `resources/server/node_modules` if the build includes them — check `scripts/build-server.mjs`).
- Do not copy the owner's live data from this machine (owner decision Q7).
- The health check must go through the **listener**, not loopback, or it proves nothing.
- If the host's Node 22 is used by accident, the app still runs but differs from the tested
  runtime; assert the version in the install output.

## Acceptance

- `waffle-host` survives `systemctl --user restart` and a full reboot (ask the owner before
  rebooting).
- A paired device fetches and writes through the listener.
- ERP memory/load unchanged within noise; numbers recorded.
- `docs/host-setup.md` is complete enough for the owner to repeat it.
