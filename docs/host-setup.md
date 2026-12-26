# Host setup — the desktop AppImage is the host

The AppImage on this machine (`LearnHarnessWaffle-<version>-x86_64.AppImage`) is the
**always-on host**. Its embedded Next server owns the one data directory and is the only
writer; every other machine is a client. There is no server install, no `systemd` unit, no
`ssh` and no `rsync` step: launching the app is the whole deployment.

```
phone / tablet / laptop ── Tailscale or LAN ──► <host>:3081  (token-gated listener set)
                                                      │  device cookie auth, rate limit
                                                      ▼
                                          127.0.0.1:<random>  Next server (inside the app)
                                                      │
                       ┌──────────────────────────────┼──────────────────────────────┐
                       ▼                              ▼                              ▼
              data/waffle.db                 cloud providers                 local tools
              (single writer)                (embeddings, OCR, speech)       (display bridge)
```

The desktop child is spawned with `HOSTNAME=127.0.0.1` and `LH_REMOTE_ALLOW_LAN=1`; the
listener set is started by the app's boot hook from the `remoteAccess` settings section.

## What runs where

| Piece | Where | Notes |
|---|---|---|
| App + Next server | the AppImage | `PORT` is a free loopback port chosen at launch |
| Data | `~/.config/LearnHarness Waffle/data/` | the ONE data directory; created on first boot |
| Settings | `data/settings.json` | `remoteAccess.enabled` and `allowLan` default **true** |
| Pairing token + device ledger | `data/remote-access.json` | mode 600; host-only |
| Backups | `data/backups/` | `node scripts/host/backup.mjs` (§6) |

## 1. Which addresses are bound

The settings section `remoteAccess`:

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | run the listener set |
| `allowLan` | `true` | also bind RFC1918 LAN addresses (`LH_REMOTE_ALLOW_LAN=1` forces it on) |
| `port` | `3081` | every listener's port |
| `interfaceAddress` | `null` | when set to a private IPv4, bind exactly that address (plus loopback) |

The bind set rule: **loopback `127.0.0.1` always, every Tailscale IPv4, every RFC1918 IPv4
when LAN is allowed** — in that order, deduped, never `0.0.0.0`, never a public address. A
single address failing to bind is logged and the others stay up; a settings write converges
the set (stops removed, starts added, leaves unchanged alone).

LAN listeners are plain HTTP, so the `lh_device` cookie crosses the LAN in cleartext — fine on
a trusted home LAN, keep `allowLan` off on a shared network.

## 2. Pair a device

1. Open the app → **Settings → Devices → Pair a device**. One pairing URL (and QR) is shown
   per bound address, labelled **Tailscale** (primary), **LAN**, and **This machine**. The
   primary QR is drawn beside the list; a public tunnel origin, when configured (§3), is the
   primary instead.
2. On the phone/tablet: open the Tailscale URL (or scan its QR) — from anywhere in the
   tailnet — and pair. On a device on the same network the LAN URL works without Tailscale.
3. Revoke from the paired-device ledger, or rotate the token with **Regenerate** (every old
   QR/link dies; paired devices are untouched).

The token never leaves the host through a listener: `GET /api/remote-access` over a remote
address returns 404. `POST /api/pair` is the only unauthenticated API door; every other
request needs the device cookie (or bearer / `?access_token=`).

### Client mode (a second machine showing this host's app)

A second AppImage can load this host's data instead of its own: write
`~/.config/LearnHarness Waffle/main-host.json` with `{ "url": "http://<tailscale-ip>:3081",
"deviceToken": "<the token /api/pair returned>" }`. At launch the shell probes
`<url>/api/health`; if the host does not answer it falls back to its own local server
(independent mode, the `?lh-local` badge) and never blocks. Delete the file to go back to a
standalone install.

## 3. Optional: public HTTPS (no VPN on the phone)

A tunnel can front the same listener, so the phone works from anywhere over HTTPS:

```bash
tailscale funnel --bg --yes 3082            # or: cloudflared tunnel --url http://127.0.0.1:3082
```

Start the app with `LH_PUBLIC_PORT=3082` and `LH_PUBLIC_ORIGIN=https://<machine>.<tailnet>.ts.net`
(e.g. in the launcher's environment). The public copy binds loopback only, adds HSTS and a
`Secure` device cookie on HTTPS, trusts the tunnel's first `x-forwarded-for` hop, and caps
`POST /api/pair` at 30/minute. `/api/health` advertises `publicUrl` only while it runs, and
Settings → Devices makes that origin the primary pairing URL. Rollback: remove the two
variables and restart the app; the private listeners keep working.

## 4. Verify

```bash
# the listener set, not loopback — Settings → Devices lists the bound addresses
curl -sS -o /dev/null -w '%{http_code}\n' -H 'accept: text/html' 'http://<tailscale-ip>:3081/'   # 200 = pairing page
curl -sS 'http://<lan-ip>:3081/api/health'                                                      # {"ok":true,...}

# pair from the shell when needed
curl -sS -c /tmp/waffle-cookie -X POST 'http://<tailscale-ip>:3081/api/pair' \
  -H 'content-type: application/json' --data '{"name":"laptop","pairingToken":"<token>"}'
curl -sS -b /tmp/waffle-cookie 'http://<tailscale-ip>:3081/api/waffle/entries?limit=5'
```

A request without a device cookie is a flat 401 JSON error; a browser navigation gets the
pairing page.

## 5. Display bridge

`display-bridge` (the clock + WLED matrix) talks to the host over loopback: `hostBase`
`http://127.0.0.1:3081` in `~/.config/waffle-display-bridge/config.json` (pair with
`node tools/pair.mjs --host <url>` to change it). Its device token is an ordinary ledger entry —
revoke it in Settings → Devices like any phone.

## 6. Backups (local snapshot tool)

```bash
node scripts/host/backup.mjs                                   # → <data>/backups/<YYYY-MM-DD>/
WAFFLE_BACKUP_DIR=/mnt/backups node scripts/host/backup.mjs    # snapshots on another disk
```

The helper is standalone (plain Node, run from a checkout): it calls the real `runBackup`
(`VACUUM INTO`, line-validated JSONL, hardlinked media) and `pruneBackups` (14 daily + 6
monthly). A snapshot holds `waffle.db`, `settings.json`, the `graph/` and `chats/` trees, real
copies of `materials/`, `jobs/` and `prompts/`, and a **hardlinked** `media/` tree. `auth.json`,
`remote-access.json` (the plaintext pairing token), `debug/` and the backup tree are excluded.
Schedule it with a user cron entry:

```cron
17 3 * * * node "$HOME/src/learnharness-rebuild/app/scripts/host/backup.mjs" >/dev/null 2>&1
```

### 6.1 Restore drill (run it, do not assume it)

This drill was first executed on 2026-11-02; timings are from that run (details in
`docs/superpowers/progress/seg/21-hardening.md`). Snapshot paths are
`<data>/backups/<YYYY-MM-DD>/`.

**A. Restore into a clean directory and boot a scratch instance**

```bash
SNAP="$HOME/.config/LearnHarness Waffle/data/backups/$(date +%F)"
CLEAN=$(mktemp -d /tmp/waffle-restore-XXXXXX)
cp -a "$SNAP/." "$CLEAN/"

# SCRATCH COPY ONLY: turn the listeners off, or the copy fights the host for
# <address>:3081 (its bind fails, but keep the copy quiet anyway).
node -e 'const fs=require("node:fs");const p=process.argv[1];const j=JSON.parse(fs.readFileSync(p,"utf8"));j.remoteAccess={...(j.remoteAccess||{}),enabled:false};fs.writeFileSync(p,JSON.stringify(j,null,1))' "$CLEAN/settings.json"

# the standalone server (extract it from the AppImage, or `npm run build` + scripts/build-server.mjs)
cd .next/standalone
LH_DATA_DIR="$CLEAN" PORT=3081 HOSTNAME=127.0.0.1 NODE_ENV=production \
  LH_DESKTOP_API_SECRET=$(openssl rand -hex 32) node server.js &
```

The launch secret is per launch (the app generates `LH_DESKTOP_API_SECRET` each time), so the
scratch instance sets its own; keep that value in the shell and send it as
`x-learnharness-desktop` on `curl` calls to `127.0.0.1:3081`.

Check: the entry count matches, a media GET returns the same sha256 as the live file, keyword
search finds a probe word, a reminder due during the drill fires (P1 for the drill — a P2–P4
reminder created inside 23:00–07:00 is deferred to 07:00), and with an embedding key
`mode=meaning` returns a hit. Kill the scratch instance and remove `$CLEAN`; never leave a
second server running against anything.

**B. Restore in place**

```bash
DATA="$HOME/.config/LearnHarness Waffle/data"
SNAP="$DATA/backups/$(date +%F)"

# quit the app FIRST — it is the only writer of the DB
mkdir -p /tmp/waffle-pre-restore && chmod 700 /tmp/waffle-pre-restore
cp "$DATA"/waffle.db* /tmp/waffle-pre-restore/ 2>/dev/null || true
cp "$DATA/settings.json" "$DATA/remote-access.json" /tmp/waffle-pre-restore/

rm -f "$DATA/waffle.db-wal" "$DATA/waffle.db-shm"
cp "$SNAP/waffle.db" "$DATA/waffle.db"
for tree in media materials jobs prompts; do
  rm -rf "$DATA/$tree" && cp -a "$SNAP/$tree" "$DATA/$tree"
done
cp "$SNAP/settings.json" "$DATA/"
node -e 'const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(process.argv[1]);console.log(db.prepare("PRAGMA integrity_check").get());db.close();' "$DATA/waffle.db"
# then relaunch the app and re-run §4
```

A restore into a fresh data dir loses the pairing token and device ledger: re-pair every device
(§2). An in-place restore keeps `remote-access.json`, so existing pairings survive. Material
paths are relative to the data dir, so a snapshot restored elsewhere works unedited.

### 6.2 Cloud media keys, then reindex

Embeddings, OCR and speech are cloud calls made by the app process (there is no local model):
set the provider keys in Settings → Providers (OpenAI / Mistral / Together / Vercel AI Gateway
for embeddings; an image-capable vision model for OCR; a Deepgram key for speech), pick the
embedding provider, then backfill from Settings → Providers → Embeddings (or `POST
/api/waffle/ml/reindex` over loopback with the launch's secret). Without an embedding key
`mode=meaning` answers `semanticAvailable:false`; keyword search is unaffected.

## 7. Optional: HTTPS via Tailscale Serve (local only)

```bash
tailscale serve --bg --https=443 http://127.0.0.1:3081
```

If Serve is unavailable, nothing depends on it: Tailscale already encrypts the wire.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| a device cannot reach the host | that address is not bound: check Settings → Devices; Tailscale running? `allowLan` on for LAN? |
| listener starts then drops | the port is taken on that address (`ss -ltnp \| grep 3081`); boot never fails — the other addresses stay up |
| "wrong pairing token" | the token was regenerated (Settings → Devices); scan the current QR |
| second machine shows `?lh-local` | its `main-host.json` host did not answer `/api/health` in 2.5 s; it serves its own data until the next launch |
| display bridge shows nothing | its config `hostBase` must be `http://127.0.0.1:3081` and its token must be in the ledger |
| semantic search returns `semanticAvailable:false` | no embedding provider key picked; see §6.2 |
| photos "No text" / voice "No transcript" | no vision model / no Deepgram key; the feature degrades to unavailable |

## Do not

- run a second copy of the app against `~/.config/LearnHarness Waffle/data` (one writer only);
  a second machine joins as a client (§2);
- expose `port 3081` on a public address — bind addresses are private by construction;
- commit `remote-access.json` or copy the pairing token off the host.
