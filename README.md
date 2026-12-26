# Pinkmans Build

**This is a modified fork of LearnHarness — not built from the ground up.**
All credit for the original design and implementation belongs to
[Amos Blomqvist](https://github.com/amosblomqvist/learnharness); this project
is a version of his LearnHarness (AGPL-3.0, © Amos Blomqvist) with additional
changes layered on top. LearnHarness is an agent harness for learning: adaptive
teaching, practice, and a persistent knowledge graph.

Pinkmans Build lives in its own repository and is based on [LH Waffle](https://github.com/FaijulMesbha/LH-Waffle), itself a modified fork of [LearnHarness](https://github.com/amosblomqvist/learnharness) by Amos Blomqvist (AGPL-3.0). It is not built from the ground up.

**This fork adds, on top of upstream 0.3.8:**

| Area | Delta |
|---|---|
| Identity | Renamed **LearnHarness Waffle** (own icon, own userData dir — it runs fully isolated beside any upstream install) |
| Updater | Upstream GitHub update feed removed; in-app updates are dormant (see `electron-builder.yml` header) |
| Ingestion | Native PDF / PPTX / DOCX import, structure-aware chunking with page/slide provenance, parallel map → single-consolidation extraction *(M1 — done)* |
| Graph | Node inspector with source links, derivation-path highlight, cluster collapse + arrange-by-source, layout quality + pin/unpin *(M2 — done)* |
| Sync | The desktop AppImage IS the host: one authenticated listener set (loopback + Tailscale + LAN); token-paired devices *(M3 — done — see Host mode)* |
| Mobile | Android APK (Capacitor client of the host) *(M4 — deferred to the Android waves; this tree is app-side only)* |

Fork decisions and deviations are documented in [`docs/waffle.md`](docs/waffle.md).

## Waffle Core

The fork's own layer on top of the harness — one local record, shared by the
desktop app and a small always-on host:

- **Capture** text, a photo or a voice note; the outbox retries and every write
  takes an `Idempotency-Key`, so a dropped response can be replayed safely.
- **Inbox, Today and Tasks** — a capture log, a daily surface, and a list/board
  with projects, sections, labels, saved views and keyboard shortcuts.
- **Memory search** — FTS5 keyword and cloud embeddings fused into one
  grouped result list (keyword still answers when no embedding key is set).
- **Academic** — courses, assessments, readings and imported books/slides,
  with a study-plan importer and language-aware teaching.
- **Reminders** — the host schedules them and writes a notification outbox;
  only the paired phone rings (the host shows no OS notifications).
- **Cloud media work, no local inference** — embeddings, photo OCR and speech
  transcription are cloud calls (an OpenAI-compatible embeddings provider, the
  image-capable vision model, Deepgram). Without those keys search stays
  keyword-only and photos/voice notes simply carry no text — never a wrong one.
- **One browser door** — the Next server binds `127.0.0.1` only; other devices
  reach it through the host's private-interface listener after pairing.

The record lives in one SQLite file with `VACUUM INTO` snapshots (14 daily + 6
monthly, media hardlinked) and a documented restore drill. The design is
[`docs/superpowers/specs/2026-11-01-waffle-core-design.md`](docs/superpowers/specs/2026-11-01-waffle-core-design.md);
the as-built architecture is [`docs/architecture.md`](docs/architecture.md) §15.

## Pinkmans Build

A separate release build for learning spoken/conversational Arabic on
Kali Linux. Download it from GitHub Releases:
<https://github.com/FaijulMesbha/Pinkmans-Build/releases>.

The build ships a guided in-app setup for the keys it needs:

- **DeepSeek API key** — the AI model
- **Tavily API key** — web search
- **Deepgram API key** — voice/dictation

This build defaults to Arabic with spoken/conversational teaching, hides Brave, and walks you through the three keys inside the app on first launch.

Brave search has been removed in this build. On Kali Linux, install in one
command:

```bash
curl -fsSL https://github.com/FaijulMesbha/Pinkmans-Build/releases/download/pinkmans-build/pinkmans-install.sh | bash
```

## Build (Linux, on this machine)

```bash
export PATH="$HOME/tools/node26/bin:$PATH"   # upstream targets Node 26
npm ci
npm run build                                # Next standalone
node scripts/build-server.mjs                # curate server payload
npx electron-builder --linux --x64 --publish never
# → dist/LearnHarnessWaffle-<version>-x86_64.AppImage (+ .deb)
```

All upstream gates apply to every change: `npm run typecheck`, `npm test`
(2339 deterministic tests), `npm run lint`.

## Host mode (the desktop AppImage is the host)

Launching the AppImage makes this machine the **host**: its embedded server owns the one
data directory (`~/.config/LearnHarness Waffle/data`), and the token-gated remote listener
set binds loopback plus every private IPv4 — **Tailscale** and **LAN** — on port `3081`. The
Next server itself stays on `127.0.0.1`. Remote access ships on; every other machine is a
client: a paired phone/tablet browser, or a second AppImage in client mode
(`main-host.json`) that falls back to its own local server when the host does not answer.
There is no server install, `systemd` unit, `ssh` or `rsync` step.

Settings → Devices shows one pairing URL + QR per bound address (Tailscale primary, then
LAN, then this machine). The full runbook — bind rules, pairing, public tunnel, backups,
restore drill — is [`docs/host-setup.md`](docs/host-setup.md).

## License

AGPL-3.0-only, unchanged — see [LICENSE](LICENSE). All credit for the
original design and implementation belongs to Amos Blomqvist and upstream
contributors; this fork's changes are also AGPL-3.0.
