# Segment 17 — Host deployment

status: done
commits: 6f2633e, 1278c5e, 1bca13b, 8ee86e4, 8d81710
gates: tsc=0 eslint=0 tests=13/13
evidence: `tailscale ping 100.124.202.57` → pong via DERP(sin) 63ms; `ssh -o ConnectTimeout=8 waffle@100.124.202.57 'uname -a'` → Linux 7.0.0-38 Ubuntu 26.04; host `node install.mjs --dry-run` then real install → Node v26.12.1 sha256 0fd1eb77… verified, units+env mode 600 secret 96 chars, `~/bin` helpers; re-run → `already installed`/`unchanged`/`kept existing`; `loginctl enable-linger waffle` self-service → Linger=yes; `systemctl --user enable --now waffle-host waffle-ml` → both enabled+active, wants symlinks in default.target.wants; `upgrade.mjs` → build-server + 12 worker sources/38 ML packages assembled, worker ping ok, rsync 340 MB, loopback GET /api/waffle/entries 200 (migrations applied), listener `http://100.124.202.57:3081/` 200; loopback PUT /api/settings/remoteAccess {enabled:true,port:3081,interfaceAddress:100.124.202.57} 200 then GET /api/remote-access 200 (pairing token, listener 100.124.202.57:3081); laptop POST /api/pair 200 (device dev_772c49a383686bfd), GET /api/waffle/entries 200, POST capture 200 (entry 01M6B84XXMV2X0DMJCQZ), same Idempotency-Key replay 200 same id → exactly 1 entry, GET /api/waffle/search?q=host%20smoke 200 hit, unauthenticated 401, /api/waffle/ml/status 200; `systemctl --user restart waffle-host` → new PID, listener 200 again; ERP before→after: free used 4621→4648 MB (available 10983→10956), loadavg 0.31/0.34/0.19 → 0.12/0.29/0.21, erp-db 112.6→112.2–112.5 MiB @0.00–0.01% CPU, uvicorn RSS 273364→273364 KB; waffle-host 93.2 MB (peak 127.1) and waffle-ml 29.4 MB under 3G/1500M caps; `node node_modules/tsx/dist/cli.mjs --test tests/host-scripts.test.ts` → 13/13; tsc=0 eslint=0

## Tasks

- [x] 17.1 Runtime + install/upgrade/backup scripts + units
- [x] 17.2 Deploy to the host and verify (owner gate)

## Notes

- Deployed state (2026-11-01, Asia/Kuala_Lumpur ≈15:43–15:52): `waffle-host.service` +
  `waffle-ml.service` enabled and active under `systemctl --user`, `Linger=yes`, listener on
  `100.124.202.57:3081`, data dir `/home/waffle/.config/LearnHarness Waffle/data` created fresh
  by the app (no migration, owner decision Q7). Laptop paired as `laptop` (`dev_772c49a383686bfd`).
  Scripts staged at `~/.local/share/waffle/stage/`; payload at `~/.local/share/waffle/app/`.
- **Full-reboot acceptance is owner-executed, not conductor-executed: `sudo reboot` on the host,
  then after login `systemctl --user is-active waffle-host` must be `active` and
  `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3081/api/waffle/entries` must be 200.**
  (I could not do it: `CanReboot` = `challenge`, `sudo -n` needs a password, and the box runs the
  ERP plus the owner's tty2 session. Boot-survival mechanism IS proven: Linger=yes, both units
  `enabled`, wants symlinks present, `systemctl --user restart waffle-host` survived.)
- ERP before/after numbers exactly as measured (host, 15:43 vs 15:52): `free -m` used
  **4621 → 4648 MB** (available 10983 → 10956, buff/cache 10958 → 11332), `/proc/loadavg`
  **0.31 0.34 0.19 → 0.12 0.29 0.21**, `docker stats --no-stream` erp-db
  **112.6 MiB → 112.2–112.5 MiB @ 0.00–0.01 % CPU**, uvicorn RSS **273364 KB → 273364 KB
  (unchanged)**. Waffle's own footprint: `waffle-host` **125.6 MB** (peak 127.1; 93.2 MB after the
  restart) and `waffle-ml` **29.4 MB** — far under the 3 GB / 1500 MB `MemoryMax` caps.
- The `--exclude=/dist` fix found on the host: `upgrade.mjs`'s rsync filter is **anchored
  deliberately**. A bare `--exclude=dist` matches every path component named `dist`, including
  `node_modules/next/dist` (the framework), so the payload arrived without
  `next/dist/server/next.js` and the unit restarted forever with `MODULE_NOT_FOUND`. `/dist`
  excludes only a top-level build dir. `syncArgs()` is exported and
  `tests/host-scripts.test.ts` now proves a nested `dist` ships while a top-level one does not.
- `tailscale serve` remains owner-gated: `tailscale serve status` → `No serve config`;
  `tailscale set --operator=waffle` → `Access denied: checkprefs access denied / Use 'sudo tailscale
  set --operator=waffle'`. Nothing depends on it — Tailscale encrypts the wire and voice uses the
  native recorder (design §6.2). The exact owner command is in `docs/host-setup.md` §7.
- Observed (not a decision of this segment): segment 08's `worker-client` does not attach to the
  `waffle-ml.service` socket — it unlinks it and spawns its own child, which lands in the
  **host unit's** cgroup (`systemctl --user status waffle-host` shows a `worker.ts` child). So the
  enabled ML unit runs a second, idle worker on `/home/waffle/.config/LearnHarness Waffle/data/ml.sock`
  and the E-core pinning only applies to that one, not to ML work the app spawns. Recorded here so
  segment 08's follow-up can decide; no interface was changed.
- `install.mjs` was re-run on the host and printed `already installed` / `unchanged` /
  `kept existing … (secret 96 chars)`: idempotency and secret preservation proved live.
## Blocked

None — resolved. 17.2 was previously blocked because the host went silent at 17:20 (SSH connect
timeout, `tailscale ping` no reply). On resume the tailnet answered again (`tailscale ping` pong
via DERP, `ssh -o ConnectTimeout=8` returned `uname`; uptime 24 days, so the box never rebooted —
it was a network/suspend stall, not a power event) and the runbook above was executed end to end.

## Deviations

(none)
