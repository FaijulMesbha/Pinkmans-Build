# Waffle Core — memory bank, task engine, and academic tracker

**Status:** approved by the owner 2026-11-01. Implementation follows the plan in
`docs/superpowers/plans/2026-11-01-waffle-core-plan.md`, executed segment by segment from
`docs/superpowers/prompts/`.
**Owner:** Waffle (one human, ADHD, studies in English; Bangla best-effort).
**Written:** 2026-11-01 (Asia/Kuala_Lumpur).
**Base:** LearnHarness Waffle `0.3.8-waffle.0` @ `32869f7` (`app/`), mobile shell `954b9c3` (`mobile/`).
**Companions:** `HANDOFF.md`, `PLAN.md`, `app/docs/waffle.md`.

---

## 1. Intent

One app that holds three kinds of thing in one place, so nothing has to be rediscovered
or remembered twice:

1. **The memory bank** — what I solved, what I liked and why. Capture in under ten
   seconds, find it later by keyword *or* by description.
2. **The task engine** — a Todoist-grade reminder system: projects, sections, labels,
   priorities, due dates, deadlines, recurrence, reminders, and a Today view.
3. **The academic tracker** — courses, timetable, assessments, readings, lectures, grades.

The existing LearnHarness (teaching sessions, quizzes, knowledge graph) stays. The new
surfaces live in the same shell, same visual language, with a gold accent for the
things that are "now".

**Success looks like:** a capture is never lost and never takes more than a few seconds;
a deadline never arrives unnoticed; the thing I solved six months ago surfaces when I
start describing it again.

---

## 2. Goals, non-goals, anti-goals

### Goals

- **G1** One flat, searchable log (`entries`) for solutions, preferences, notes, wins —
  with photos, audio, OCR text, and "why I liked it".
- **G2** A task engine with Todoist's *reminder* behaviour: natural-language Quick Add,
  projects/sub-projects/sections, labels, P1–P4, due dates/times, deadlines, durations,
  subtasks, notes, recurring tasks (fixed **and** completion-based), multiple reminders,
  snooze, postpone, completion history.
- **G3** Reminders that actually arrive **only on the Vivo X200 Pro**, at the right
  second, including when the host is off or the phone is offline.
- **G4** Google Calendar as the timeline of record: tasks, class blocks, and assessment
  deadlines are mirrored into one app-managed Google calendar, two-way sync. No
  hand-built calendar grid.
- **G5** Academic record: terms, courses, weekly timetable, assessments with weights and
  scores, readings, lectures; grades computed from weights.
- **G6** Local-first intelligence: embeddings, speech-to-text, OCR run on the host;
  a DeepSeek call only when the local path cannot do the job and the owner allows it.
- **G7** Nothing leaves the host except (a) the Google Calendar mirror the owner asked
  for, and (b) explicitly-approved DeepSeek/vision calls.
- **G8** The ERP server on the same machine keeps its resources: our work is capped,
  low-priority, and defers when the machine is busy.

### Non-goals (declined or not now)

- Collaboration, sharing, assignees, comments-by-others.
- Email-to-task, email/SMTP notifications, daily email digests.
- Web Push, browser extensions, Slack/Gmail/Zapier/GitHub/IFTTT integrations.
- Siri / Google Assistant / Alexa; Apple Watch, Wear OS, iOS.
- Karma, points, levels, gamification (a quiet weekly count replaces it).
- Todoist "Goals".
- A custom month/week calendar grid (Google Calendar owns the timeline).
- Chinese OCR / Chinese tokenisation.
- Host (laptop/tablet) OS notifications.
- A chat interface over the memory bank.
- Chart/graph visualisation of tasks.

### Anti-goals (this fails if…)

- A capture can be lost because the host was unreachable. **The outbox is non-negotiable.**
- Saving a preference requires answering a question first.
- The app becomes a second job: more than one screen before you can type.
- ML work is felt by the ERP (lag, disk churn, memory pressure, swap).
- Two systems drift: the log says one thing, Google Calendar another, tasks a third.
- Numbers shame the user (no streaks that break, no "you failed" states).

---

## 3. Owner decisions this design is built on

| # | Decision |
|---|---|
| A1 | **Approach C**: the host owns state; clients are windows onto it; every client keeps an offline outbox and a read cache. |
| A2 | **Host = `waffle-asus-tuf-gaming-f15-fx507zm`** (Ubuntu 26.04, i7-12700H, 15.6 GB, RTX 3060 6 GB) for now; migration to other hardware later must stay a data-directory move. |
| A3 | **The host also runs an ERP** (Docker `erp-db` postgres 17 + a uvicorn backend). Our work must share the machine, not take it. |
| A4 | **Projects, sub-projects, sections are in** — one place, three kinds of thing, minimal structure. |
| A5 | **P1–P4 use four colours** (the one place the palette gains colour). |
| A6 | **Google Calendar is the timeline backbone**; the app does not render its own calendar. |
| A7 | **Notifications only on the Vivo X200 Pro.** No OS notifications on the laptop or tablet. |
| A8 | **Google Calendar two-way sync is a must**; offline capture is a must. |
| A9 | **Today becomes the landing page**; the graph moves to `/graph`. |
| A10 | **Full academic tracker** (courses, timetable, assessments, readings, lectures, grades). |
| A11 | **Local models sized to the host**, multi-layer: rules → local ONNX → DeepSeek only when needed. |
| A12 | **Both OCR and voice** are required; local first, cloud only with consent. |
| A13 | **English** content; **Bangla best-effort**; no Chinese. |
| A14 | **Implementation order:** design → verify the desktop/host parts on the current machine → deploy to the host → phone support → phone notifications first, then the rest. |

---

## 4. Verified state of the world (2026-11-01)

### 4.1 The app

- Next.js 16 + React 19 + Tailwind 4, served by a standalone Node server inside an
  Electron 44 shell; AGPL-3.0 fork at `app/`, data under
  `~/.config/LearnHarness Waffle/data`. Live library: **34 nodes / 10 chains**; all three
  model slots on `zai:glm-5.3-flash`.
- Storage is plain JSON/JSONL ledgers (`src/store/*`); **there is no SQLite anywhere**.
- The UI conventions that must be preserved: dark `#141414 / #1C1C1C / #434343`, mono
  chrome + serif titles, no focus rings, a fixed 4 px rhythm, the settings dialog, right-hand
  drawers, notify-then-fetch SSE (`src/core/events.ts`), globalThis singletons for
  server state, pure `src/core/*` (no React, no IO), thin route handlers that compose
  `src/server/*`.
- Gates: `tsc --noEmit` 0, `eslint` 0, test suite (reported 2451 at HEAD; not re-run here).

### 4.2 Two facts that change the plan

1. **The remote door is broken in packaged builds.** `proxy.ts` requires the per-launch
   desktop secret on every `/api/*` request; `src/server/remote-access.ts` deliberately
   strips that secret when proxying. I booted the real packaged server
   (`.next/standalone/server.js`) with `LH_DESKTOP_SERVER=1`:
   - no header → `403 {"error":"Desktop API access requires the trusted LearnHarness window."}`
   - `x-lh-forwarded: 1`, no secret → the same 403
   - correct `x-learnharness-desktop` → 200
   HTML loads, every API call fails **including `/api/pair`** — so a device cannot even pair.
   It has not bitten yet only because
   `remoteAccess` is currently off and the APK is not installed. **Any phone/tablet
   feature is science fiction until this is fixed**, so it is Phase A task one.
2. **`node:sqlite` works everywhere we need it.** Node 26 → SQLite 3.54.0 with FTS5;
   Electron 44's Node 24.22 → SQLite 3.53.4 with FTS5; the host's system Node 22.23 →
   SQLite 3.51.3 with FTS5. No native SQLite dependency, no Electron rebuild. `vec0`
   is *not* compiled in — vector search will be brute-force over `BLOB`s (see §10.4);
   at our scale that is milliseconds and removes a native-extension dependency.

### 4.3 The host, measured

| Item | Value |
|---|---|
| OS / kernel | Ubuntu 26.04.1 LTS, kernel 7.0.0-38-generic |
| CPU | Intel i7-12700H — 6 P-cores (12 threads, 4.7 GHz) + 8 E-cores (3.5 GHz) = 20 threads |
| RAM | 15.6 GB (≈10.4 GB available at survey time; 4 GB swap, 831 MB used) |
| Disk | 937 GB NVMe, 848 GB free |
| GPU | RTX 3060 Laptop 6 GB, driver 580.178.04, 161 MB used (essentially idle) |
| Load | 0.27 / 0.14 / 0.08; uptime 23 days |
| cgroup | v2 with `cpuset cpu io memory pids` → per-service limits are enforceable |
| systemd | 259.5; `systemctl --user` running; `Linger=no` (must be enabled) |
| ERP | Docker `erp-db` (postgres:17) ≈113 MB; uvicorn backend ≈273 MB; idle CPU ≈0% |
| Toolchain | Node 22.23.3, Python 3.14 (no torch/transformers/numpy), `git`; **no** `sqlite3`, `tesseract`, `ffmpeg` |
| Access | `ssh waffle@100.124.202.57` works; Tailscale is up but currently **relayed via DERP (~60–90 ms)**, not direct |
| sudo | requires an interactive password → **installs must be user-space** |
| Ports | 3080–3082 free; `tailscale serve` not configured |
| HF cache | 3.3 GB, contains `NuExtract3-GGUF` only; no runtime for it installed |

Consequences written into the design: ML runs on **E-cores only** (`taskset -c 12-19`)
with `nice 19` / `ionice idle`; no GPU by default; no `apt` packages — OCR is
`tesseract.js` (WASM) and audio is uploaded as WAV so no `ffmpeg` is needed; the service
runs under `systemctl --user` with `Linger` enabled; the Node 26 runtime is downloaded
into `~/.local/share/waffle/runtime`.

### 4.4 The devices

| Device | Role | How it reaches the app |
|---|---|---|
| ASUS TUF (host) | server, scheduler, Google sync, ML | local browser at `http://127.0.0.1:3081` |
| Personal laptop (CachyOS, this machine) | authoring + daily use | Tailscale HTTPS (or LAN) |
| Samsung S9 Ultra | reading, board, tables; **no OS notifications** | browser / APK |
| Vivo X200 Pro (OriginOS) | **the only notification device** | APK (Phase C) |

---

## 5. Approaches considered

### 5.1 Where the engine lives

| | Approach | Cost | Verdict |
|---|---|---|---|
| A | Host SQLite, thin clients | one truth, no conflicts; capture fails offline | safe, but breaks the habit |
| B | SQLite per device + sync/CRDT | 4–6 weeks of sync work; three model copies; contradicts M3 | rejected |
| **C** | **A + client outbox + read cache** | one extra client queue; capture never fails | **chosen (A1)** |

### 5.2 How reminders reach the phone

| | Approach | Verdict |
|---|---|---|
| R-A | Native local alarms in the APK (`@capacitor/local-notifications` + exact alarms), schedule pulled from the host | **chosen for the end state** |
| R-B | Web Push (VAPID) | rejected — does not work inside a Capacitor WebView (no push service); works only in a browser tab, and routes through Mozilla/Google infrastructure |
| R-C | Google Calendar event reminders | **chosen as the interim channel** (phases B–C) and as a visual mirror; OS calendar notifications are reliable and free |
| R-D | ICS feed | not needed once R-C exists |

The end state is R-A with R-C as a visual mirror and a fallback. During phases B–C, R-C
is the only channel that can ring the phone before the APK exists.

### 5.3 Google Calendar auth

| | Approach | Verdict |
|---|---|---|
| OAuth 2.0 (installed app, loopback) | click-to-connect; but an app in *Testing* status gets 7-day refresh tokens, so it must be published (unverified) to survive | acceptable fallback |
| **Service account** | a JSON key in `data/google/`, never expires, works headless; app creates the "Waffle" calendar and shares it with the owner's Gmail | **chosen** |

One-time setup by the owner: create a Google Cloud project → enable the Calendar API →
create a service account → download the JSON key. Five minutes, free, no billing.
Scope: `https://www.googleapis.com/auth/calendar.app.created` (confirmed present in
Google's current scope list: "see, create, and modify calendars made by your app"), which
covers creating the Waffle calendar and managing its events. If Google refuses calendar
creation for a plain service account (it depends on the account type and API version), the
fallback is one manual step — the owner creates "Waffle" in the Google UI and shares it with
the service account's address as *Make changes to events*; the app then reads the calendar
list and uses it. Same code path, one extra click, and the design does not depend on which
one happens.

### 5.4 Intelligence layering

| Tier | Runs | Used for |
|---|---|---|
| 0 | deterministic rules (pure core) | date/time/recurrence parsing, classification by kind, tag suggestions, grade arithmetic, scheduling |
| 1 | local ONNX on the host | embeddings (semantic search, "seen before"), Whisper (voice), tesseract.js (OCR) |
| 2 | DeepSeek V4.1 Flash (API, consented) | task extraction from pasted text, OCR cleanup, summaries, ambiguous parsing, weekly review — never on the capture path |

Tier 2 is off by default until a key is present; every call is logged with token counts and
respects a daily budget.

---

## 6. System architecture

```
                    ┌─────────────────────────── ASUS TUF host (Ubuntu) ──────────────────────────┐
                    │                                                                             │
  laptop (browser)  │  systemd --user: waffle-host.service                                        │
  tablet (browser)  │    ├─ Next standalone server  :3081  (127.0.0.1)                            │
  phone (APK)  ─────┼──►   ├─ /api/waffle/*  (routes → src/server/waffle/*)                      │
     │              │    ├─ scheduler tick (15 s)        ── reminders, Google sync poll           │
     │              │    ├─ SSE /api/events                (new fact: waffle-changed)              │
     │              │    └─ SQLite  data/waffle.db  (WAL, single writer)                          │
     │              │                                                                             │
     │              │  systemd --user: waffle-ml.service  (taskset 12-19, nice 19, 1.5 GB cap)     │
     │              │    ONNX: e5-small embed · whisper-base · tesseract.js                        │
     │              │    queue, idle-unload, nightly backfill window                              │
     │              │                                                                             │
     │              │  docker: erp-db (postgres 17) + ERP backend (untouched, P-cores)              │
     │              └─────────────────────────────────────────────────────────────────────────────┘
     │                                              │
     │                            Google Calendar API (service account, poll 5 min)
     │                                              │
     └── Tailscale (Serve optional, HTTP inside) ───┘
```

### 6.1 Processes and limits

| Unit | Limit | Why |
|---|---|---|
| `waffle-host.service` | `CPUQuota=250%`, `MemoryMax=3G`, `Nice=5`, `IOWeight=50`, `Restart=always` | the web app must stay responsive without starving the ERP |
| `waffle-ml.service` | `AllowedCPUs=12-19` (E-cores), `CPUQuota=600%`, `MemoryMax=1500M`, `Nice=19`, `IOSchedulingClass=idle`; stateless, unix socket, **no database access** (§10.0) | ML never competes with the ERP's P-cores; the 8 E-cores are idle otherwise |
| SQLite | `journal_mode=WAL`, `synchronous=NORMAL`, `busy_timeout=5000`, `mmap_size=64MB` | crash-safe, single writer, no fsync storm |
| GPUs | not used in v1; optional `WAFFLE_ML_DEVICE=cuda` later | the 3060 belongs to the ERP's headroom |
| Backfill window | 02:00–05:00 local | batch embedding/OCR never runs while the owner works |
| Idle gate | skip background jobs when `loadavg1 > 3` or `MemAvailable < 3 GB`; re-check in 5 min | the ERP wins |

### 6.2 Doors and deployment (user-space, no sudo)

| Door | Who uses it | Authentication |
|---|---|---|
| **A** | the Electron window (single-machine mode / development) | the per-launch `x-learnharness-desktop` secret, set by the shell |
| **B** | **every browser** — the host's own, the laptop, the tablet, the phone | the M3 listener on the private interface: device token → `lh_device` cookie, rate-limited, per-device revoke |
| **C** | nothing | there is no unauthenticated `/api/*` path |

The Next server still binds `127.0.0.1` only. Browser traffic reaches it **exclusively**
through the M3 listener, which authenticates the device and then injects the desktop
secret (§6.3). The host's own browser pairs like any other device — open
`http://<tailscale-ip>:3081/?key=…` once; the Electron window is the only door that skips
pairing, and it cannot leave the host.

Tailscale Serve is **optional and layered on top**, never a replacement: if it accepts a
non-loopback target, `tailscale serve --bg --https=443 http://100.x.y.z:3081` terminates
TLS in front of the listener (the listener's own auth still applies); if it refuses, it is
dropped and the tailnet speaks HTTP — Tailscale already encrypts the wire. Nothing in the
feature set depends on Serve. The phone records audio with Android's native recorder
(§11.2), so voice does not need a secure browser context. `tailscale serve` needs root or
the tailnet operator; the one-time `sudo tailscale set --operator=$USER` is the **only**
root step in this design, run interactively by the owner.

```
~/.local/share/waffle/
  runtime/node/              Node 26 tarball, extracted   (user-space, no sudo)
  app/                       standalone server (next build + scripts/build-server.mjs)
  bin/waffle-host            start/stop/upgrade/backup helpers
```
The service sets `LH_DATA_DIR=/home/waffle/.config/LearnHarness Waffle/data` — the host's
one data directory, with no symlink and no second copy. **The host does not also run the
Electron app against it** (two writers, two truths): on the host, local access is a
browser; single-machine mode is the AppImage on a laptop, with its own directory on that
machine. Migration to another machine is `rsync -a` of that one directory.

- `systemctl --user enable --now waffle-host` + `loginctl enable-linger waffle`.
- **The AppImage is single-machine mode.** Its own data dir, its own Electron window, no
  remote door required. The host service is multi-device mode. They are never pointed at
  the same data directory; the backup/restore story treats them as two deployments of one
  schema, not two truths (§14).
- **Migration to new hardware = stop, copy `~/.config/LearnHarness Waffle`, start.** No
  database paths are hardware-specific; absolute paths live only in the service file.

### 6.3 The remote-gate fix (Phase A, first task)

The listener strips any client-supplied `x-learnharness-desktop` and injects the host's
own secret **on every request it forwards** — for `/api/pair` once it has accepted that one
allowlisted door (POST only; the route still enforces the pairing token), and for
everything else only after the device cookie or bearer has been verified. The secret never
leaves the host; a remote client can never forge it. This also covers pairing itself,
which today 403s through the same gate. This is what makes the listener a *trusted
local proxy* rather than a second door: browsers have exactly one way in, the Electron
window has its own, and no `/api/*` path is reachable unauthenticated. Regression test: the
proxy suite asserts `x-learnharness-desktop` is present exactly once on authenticated
upstream requests, that a forged inbound header is discarded, and that an unpaired
request is refused by the listener before it can reach Next.

---

## 7. Storage

### 7.1 Doctrine

- **One new database file**, `data/waffle.db`, beside the existing ledgers. The graph,
  chats, and settings keep their current stores; nothing is rewritten.
- **One writer**: the host process. Routes call `src/server/waffle/*`; those modules own
  every SQL statement. `src/core/waffle/*` holds only pure functions (parsing, scoring,
  recurrence, grade math) and takes its inputs as arguments.
- **Migrations** are numbered, forward-only, applied in a transaction, and recorded in
  `schema_migrations`. A failed migration leaves the database untouched.
- **Backups** nightly at 03:00 into `data/backups/<date>/`: `waffle.db` via `VACUUM INTO`
  (a consistent snapshot), the JSON stores that share this directory (`graph/`, `chats/`,
  `settings.json`, `remote-access.json`) copied **line-validated** — a trailing partial
  JSONL line is dropped, never guessed at — and `media/` as a hardlink mirror. Keep 14
  daily + 6 monthly. **Excluded on purpose:** `models/` (re-downloadable) and `auth.json`
  (BYOK keys are re-entered after a restore, never copied into a backup tree).
  `WAFFLE_BACKUP_DIR` can point snapshots at another disk; the default is the same disk and
  the docs say plainly that this is not an off-machine backup. Restore = stop → replace
  `data/` → `PRAGMA integrity_check` → start; drilled in Phase E on a clean directory.
- **Ids**: ULID-style sortable ids (`Date.now()` base32 + random), generated in core so
  tests are deterministic with an injected clock.

### 7.2 Schema (v1)

```sql
-- ── the log ────────────────────────────────────────────────────────────────
CREATE TABLE entries (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL,          -- solution|preference|note|win|capture
  title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  why TEXT,                                          -- "what did you like about it?"
  collection_id TEXT, source TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT,
  pinned INTEGER NOT NULL DEFAULT 0, meta TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE collections (id TEXT PRIMARY KEY, name TEXT NOT NULL, sort TEXT, created_at TEXT NOT NULL);
CREATE TABLE media (
  id TEXT PRIMARY KEY, owner_type TEXT NOT NULL, owner_id TEXT NOT NULL,  -- entry|task
  kind TEXT NOT NULL,                                                    -- image|audio|file
  path TEXT NOT NULL, mime TEXT, bytes INTEGER, duration_ms INTEGER,
  ocr_text TEXT, transcript TEXT, ocr_state TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL
);
CREATE TABLE entry_links (from_entry_id TEXT, to_entry_id TEXT, relation TEXT, created_at TEXT,
                          PRIMARY KEY (from_entry_id, to_entry_id, relation));
CREATE TABLE tags (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, color TEXT);
CREATE TABLE entry_tags (entry_id TEXT, tag_id TEXT, PRIMARY KEY (entry_id, tag_id));

-- search: ONE store-maintained external-content index over every searchable object
CREATE TABLE search_index (
  rowid INTEGER PRIMARY KEY,
  owner_type TEXT NOT NULL,      -- entry|task|course|assessment|reading|lecture
  owner_id TEXT NOT NULL,
  title TEXT, body TEXT, extra TEXT,
  UNIQUE (owner_type, owner_id)
);
CREATE VIRTUAL TABLE search_fts USING fts5(
  title, body, extra, content='search_index', content_rowid='rowid',
  tokenize="unicode61 remove_diacritics 0", prefix='2 3'
);

-- ── tasks ──────────────────────────────────────────────────────────────────
CREATE TABLE projects (
  id TEXT PRIMARY KEY, parent_id TEXT, kind TEXT NOT NULL DEFAULT 'project', -- project|area
  name TEXT NOT NULL, color TEXT, sort TEXT, archived_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE sections (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, sort TEXT);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT, section_id TEXT, parent_id TEXT, entry_id TEXT,
  title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
  due_at TEXT, due_has_time INTEGER NOT NULL DEFAULT 0, due_timezone TEXT,
  deadline_at TEXT, duration_min INTEGER,
  priority INTEGER NOT NULL DEFAULT 4 CHECK (priority BETWEEN 1 AND 4),
  recurrence_rule TEXT, recurrence_mode TEXT,             -- NULL|fixed|completion
  recurrence_dtstart TEXT,
  completed_at TEXT, completed_count INTEGER NOT NULL DEFAULT 0,
  uncompletable INTEGER NOT NULL DEFAULT 0,
  order_key TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  archived_at TEXT, meta TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE reminders (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
  kind TEXT NOT NULL,                                     -- absolute|relative|recurring|location
  trigger_at TEXT, offset_min INTEGER, rrule TEXT, rrule_dtstart TEXT,
  place_label TEXT, latitude REAL, longitude REAL, radius_m INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  next_fire_at TEXT, next_fire_occurrence TEXT,           -- denormalised, see §8.2
  snoozed_until TEXT, last_fired_at TEXT, fire_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE task_completions (id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
                               occurrence_at TEXT, completed_at TEXT NOT NULL, device_id TEXT);
CREATE TABLE task_tags (task_id TEXT, tag_id TEXT, PRIMARY KEY (task_id, tag_id));
CREATE TABLE activity (id TEXT PRIMARY KEY, at TEXT NOT NULL, device_id TEXT,
                       kind TEXT NOT NULL, entity_type TEXT, entity_id TEXT, payload TEXT);
CREATE TABLE saved_views (id TEXT PRIMARY KEY, name TEXT NOT NULL, surface TEXT NOT NULL,
                          config TEXT NOT NULL DEFAULT '{}', sort TEXT,
                          pinned INTEGER NOT NULL DEFAULT 0);

-- ── academic ───────────────────────────────────────────────────────────────
CREATE TABLE terms (id TEXT PRIMARY KEY, name TEXT NOT NULL, start_date TEXT, end_date TEXT, kind TEXT);
CREATE TABLE courses (id TEXT PRIMARY KEY, term_id TEXT, code TEXT NOT NULL, title TEXT NOT NULL,
                      instructor TEXT, credits REAL, color TEXT, notes TEXT, archived_at TEXT,
                      created_at TEXT NOT NULL);
CREATE TABLE class_blocks (id TEXT PRIMARY KEY, course_id TEXT NOT NULL,
                           weekday INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),
                           start_min INTEGER NOT NULL, end_min INTEGER NOT NULL,
                           room TEXT, kind TEXT, valid_from TEXT, valid_to TEXT, gcal_event_id TEXT);
CREATE TABLE assessments (id TEXT PRIMARY KEY, course_id TEXT NOT NULL, title TEXT NOT NULL,
                          kind TEXT NOT NULL, due_at TEXT, deadline_at TEXT,
                          weight_pct REAL, max_score REAL, score REAL,
                          status TEXT NOT NULL DEFAULT 'open', task_id TEXT, notes TEXT,
                          created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE readings (id TEXT PRIMARY KEY, course_id TEXT NOT NULL, title TEXT NOT NULL,
                       source TEXT, pages TEXT, due_at TEXT,
                       status TEXT NOT NULL DEFAULT 'unread', entry_id TEXT);
CREATE TABLE lectures (id TEXT PRIMARY KEY, course_id TEXT NOT NULL, on_date TEXT NOT NULL,
                       topic TEXT, session_id TEXT, source_id TEXT, entry_id TEXT);

-- ── machine-learning + calendar + delivery ─────────────────────────────────
CREATE TABLE embeddings (
  owner_type TEXT NOT NULL, owner_id TEXT NOT NULL, model TEXT NOT NULL,
  dim INTEGER NOT NULL, vec BLOB NOT NULL, text_hash TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_type, owner_id, model)
);
CREATE TABLE ml_jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, owner_type TEXT, owner_id TEXT,
                      state TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0,
                      last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE model_state (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE gcal_state (id INTEGER PRIMARY KEY CHECK (id = 1), calendar_id TEXT,
                         sync_token TEXT, last_full_sync_at TEXT, last_poll_at TEXT,
                         status TEXT NOT NULL DEFAULT 'disconnected', error TEXT);
CREATE TABLE gcal_events (event_id TEXT PRIMARY KEY, calendar_id TEXT NOT NULL, task_id TEXT,
                          etag TEXT, updated TEXT, status TEXT, summary TEXT,
                          start_at TEXT, end_at TEXT, all_day INTEGER, raw TEXT);
CREATE TABLE notifications (id TEXT PRIMARY KEY, device_id TEXT, task_id TEXT, reminder_id TEXT,
                            title TEXT NOT NULL, body TEXT, fire_at TEXT NOT NULL,
                            delivered_at TEXT, acked_at TEXT, action TEXT);
CREATE TABLE client_ops (idempotency_key TEXT PRIMARY KEY, device_id TEXT,
                         applied_at TEXT NOT NULL, result TEXT);
CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT);
```

Indexes: `tasks(completed_at, due_at)`, `tasks(project_id, section_id, order_key)`,
`tasks(parent_id)`, `reminders(next_fire_at)` (partial `WHERE enabled = 1`),
`reminders(task_id)`, `entries(created_at DESC)`, `entries(kind)`,
`media(owner_type, owner_id)`, `assessments(course_id, due_at)`, `class_blocks(course_id)`,
`ml_jobs(state, created_at)`, `notifications(device_id, fire_at)`.

### 7.3 Text indexing

- **One** index for everything: entries, tasks, courses, assessments, readings and
  lectures each own one `search_index` row (`owner_type` + `owner_id`). It is written by
  the store, not by triggers, and the store rebuilds it on startup if the row count
  diverges from the six source tables — so a task title is findable from the same box as
  a memory, and keyword-over-tasks is never a later bolt-on.
- Text normalised to Unicode NFC before indexing and before querying (Bangla combining
  marks survive `remove_diacritics 0`; two spellings of the same Bengali word then match).
- `extra` carries kind, collection name, tag names, OCR text and transcripts — so one
  query finds a photo by the words on a whiteboard.
- Ranking: `bm25(search_fts, 4.0, 1.0, 2.0)` with a recency boost.
- Not trigram: Chinese is out of scope, and trigram would break 2-character words in
  Bangla. Substring fallback (`LIKE '%q%'`) is used only when a query is shorter than
  3 characters.

### 7.4 Media

`data/media/<yyyy>/<mm>/<id>.<ext>`. Images are downscaled to ≤2048 px on upload
(sharp is already a transitive dependency of the image pipeline? **no** — v1 stores the
original and lets the browser downscale before upload, so no new native dependency).
Audio is uploaded as 16 kHz mono WAV produced by the browser's `AudioContext`, so the host
needs no `ffmpeg`.

### 7.5 Settings block

The existing record (`data/settings.json`, sanitised by `src/core/settings.ts`) gains one
section, `waffle`:

```jsonc
"waffle": {
  "smartDates": true,               // C4
  "defaultCaptureKind": "capture",  // what a bare capture becomes
  "defaultReminderOffsetMin": 30,   // R1; 0 disables automatic reminders
  "snoozeDefaultMin": 10,           // R6
  "quietHours": { "from": "23:00", "to": "07:00", "p1Exempt": true },
  "mirrorRemindersToGcal": true,    // flipped off in Phase C
  "calendarId": null,               // the Waffle calendar once connected
  "ml": { "embedModel": "multilingual-e5-small", "whisperModel": "base", "budget": "light" },
  "cloudAssist": { "enabled": false, "dailyTokenBudget": 50000 }
}
```

Factory values are exactly these. Every key is optional in the record and resolved through
the existing resolver, so an old settings file keeps working.

---

## 8. Behaviour

### 8.1 Capture

1. The client writes the capture to its **outbox** (IndexedDB) and renders it instantly
   with a `pending` marker.
2. It `POST /api/waffle/entries` with an `Idempotency-Key` (the outbox id). The server
   records applied keys in `client_ops`, so a retry cannot duplicate.
3. Server: `parseCapture()` (tier 0) infers kind, due date, recurrence, priority, project,
   labels. Title = the text with parsed tokens removed; the parsed tokens are returned so
   the client can highlight them.
4. **Every capture writes an `entries` row.** The log is the truth and the words survive as
   typed. If the text parses as actionable (a date, a time, a recurrence, a priority, a
   project — or the user picked the "Task" chip), the server **also** creates a linked
   `tasks` row (`tasks.entry_id`). One box, two rows, one object as far as the user is
   concerned: "call the dentist tomorrow 5pm" becomes the entry *and* a task due at 17:00,
   and `Today` shows the task, not the entry.
5. Both rows are written in one transaction; `search_index` is updated for each; an
   embedding job is queued; `waffle-changed` is emitted. The response carries the entry and
   its task, if any. `entries.meta` holds only the parser snapshot for display and the
   source device — nothing load-bearing.
6. Post-save, the client may show (a) "what did you like about it?" for preferences,
   (b) "seen before" — the 3 nearest prior entries, (c) type/priority chips to amend.
   **None of these block the save.**
7. Undo: a 10-second toast removes both rows (hard delete only within the window;
   afterwards it is an archive).

Attachments upload separately and attach asynchronously; an entry with a pending photo is
valid. OCR runs as an `ml_jobs` row and rewrites `media.ocr_text`, then re-indexes the owner's search row.

### 8.2 Reminders and recurrence

- `recurrence_rule` is an RFC 5545 RRULE string, expanded in core by our own
  small expander (not a dependency: we need `every!` semantics and testability with an
  injected clock). Supported shapes: daily/weekly/monthly/yearly, weekdays,
  every-N-days/weeks/months, Nth-weekday-of-month, last-day-of-month, N-hourly,
  `starting`/`until`/`for N weeks`, and completion-based (`every!`) variants.
- Fixed mode: next occurrence = the next rule date after the *scheduled* occurrence.
  Completion mode: next occurrence = now + the interval, anchored to the completion time.
  Overdue fixed tasks advance to tomorrow, not today (Todoist's rule, matched deliberately).
- A reminder's `next_fire_at` is denormalised and recomputed on any write that could move
  it (task due/edit/complete, reminder edit, timezone change, snooze). The scheduler polls
  `WHERE enabled = 1 AND next_fire_at <= now` every 15 s — index-only, cheap.
- On fire: append to `notifications`, emit `waffle-changed`, advance `next_fire_at`. The
  phone pulls `/api/waffle/notifications?since=` for catch-up; its local alarms handle
  the normal case.
- Snooze sets `snoozed_until`; the reminder re-arms. Complete cancels every pending
  reminder for that occurrence and advances the task.
- **Automatic reminders** (R1): when a task first receives a due *time*, the server adds a
  relative reminder at `settings.waffle.defaultReminderOffsetMin` (factory 30, 0 = off).
  It is a real `reminders` row, so it can be edited or removed like any other.
- **Channels** (R8): mobile only — the phone APK. Desktop, tablet and email are structurally
  absent (owner ruling A7), not merely off by default.
- Location reminders: the phone registers a geofence per reminder (`radius_m`, default
  150, max 20 active). No host-side geofencing.

### 8.3 Today

Sections, in order:

1. **NOW** — overdue + due today, sorted by (priority, due time), max 7 rows visible with
   "show all". Each row: checkbox, title, project colour rail, due time. One-tap
   **Reschedule** (tomorrow / next free evening / pick a day).
2. **NEXT** — the next 7 days, grouped by day, one line each.
3. **CAPTURED** — the last three entries, faded, one line each.
4. **RESURFACED** — on Mondays and Thursdays, three old entries chosen by age + keyword
   overlap with the current week's tasks; dismissible.

No overdue count in red, no "you have 40 tasks" scolding. The number is there; the tone is not.

### 8.4 Tasks

- **Quick Add** (`Q`, `⌘K → capture`, or the gold + button): one line, live parsed-chips
  preview, `#Project`, `@label`, `!1`–`!4`, `every …`, `tomorrow 5pm`. It is the **same
  box as capture** (§8.1): `Q` opens it with the Task chip preselected, `⌘⇧Space` opens it
  in auto-detect mode. There is no second input to learn.
- **Multi-line paste** (C3): pasting a block creates one task per non-empty line, each
  parsed independently; every created task is reported in one undoable batch.
- **Smart date recognition** (C4): a setting under Settings → Waffle. Off, the parser leaves
  every date-like word in the title and creates the task undated; project/label/priority
  tokens keep working.
- **Capture ↔ task**: the entry row holds the words as typed; the task row is the
  actionable view (`tasks.entry_id`). A task created from a capture never rewrites the
  entry, and the entry never overwrites the task.
- **Task drawer**: title, notes, project/section, labels, priority, due (date + optional
  time), deadline, duration, reminders list, subtasks (one level), attachments, activity
  history, "move to", "duplicate", "delete".
- **List view**: Today / Upcoming / project / label / saved view; sort (date, priority,
  project, added) and group (day, project, priority); multi-select for bulk move,
  reschedule, label, complete, delete.
- **Board view**: columns = sections of the selected project; drag between sections.
- **Completed**: per project and globally, by month.
- **Saved views**: name + filter config (project, labels, priorities, date range, text,
  completed). Pinned to the sidebar; reorderable and hideable.
- **Insights** (V9): one collapsible "This week" card at the top of Tasks — completed,
  captured, tasks added vs finished, and a per-course workload line. No score, no streak,
  no red. It answers "how is it going" without asking for anything.

### 8.5 Memory

- **Inbox** is one chronological stream of everything captured (kind dots, gold pin for
  pinned), with unfiled tasks shown as actionable rows in the same stream. It is the
  "one place" from the owner's brief: three kinds of thing, no forced sorting.
  Entries that produced a task carry a small task badge and an inline checkbox.
- Filter by kind, collection, tag, date; group by day or collection.
- **Entry drawer**: body (prose), photos (with OCR text fold), audio (with transcript),
  why, links to related entries, tags, collection, activity.
- **Collections**: one level, optional, for "things I liked", "bugs I solved", "recipes".
  A collection is a label with a page, not a folder hierarchy.
- **Seen before**: on every save, the 3 nearest entries by hybrid score (0.6 vector /
  0.4 keyword) above a threshold; shown after save, never before.
- **Related links**: manual, plus "suggested links" from the same embedding neighbourhood.

### 8.6 Academic

- **Terms → courses → everything else.** A course has code, title, instructor, credits,
  colour, and one term.
- **Timetable**: weekly blocks (weekday, start/end, room, kind) that materialise as one
  recurring Google event per block for the term's date range.
- **Assessments**: kind (assignment/quiz/exam/project/lab/presentation), due, hard
  deadline, weight %, max score, score, status. Creating one creates a linked task
  (`assessments.task_id`) whose due date is the assessment's, so it appears in Today and
  gets reminders without duplicate entry.
- **Readings**: title, source, pages, due, status, optional link to an entry.
- **Lectures**: date, topic, links to an existing teaching session or imported source and
  to an entry — this is the bridge to the graph.
- **Linkage rules (assessment ↔ task)**, owned by one `academic-link.ts` module with tests:
  - Creating an assessment with a date creates/updates its task; the date is written to
    both in one transaction, so they cannot diverge by construction.
  - Editing either due date updates the other; completion of the task marks the assessment
    `submitted` (and un-completing returns it to `open`).
  - Deleting the assessment deletes the linked task after a confirm; deleting the task
    clears `assessments.task_id` and leaves the assessment open — the record is never
    silently destroyed.
  - `Today` renders the task only; an assessment with a linked task is never shown twice.
  - Archiving a course hides the course and its timetable; its tasks stay until completed
    or archived individually.
  - `readings.entry_id` / `lectures.entry_id` are references, not sync: reading status
    lives on the reading, the note lives on the entry.
- **Grade**: weighted average over scored assessments; "what do I need on the remaining
  X%" helper. Never a judgment; a calculation.
- All of it is optional. A user with no courses still gets a working app.

### 8.7 Search

One endpoint, one box, two modes:

- **Keyword** — FTS5 bm25 over entries + tasks + academic titles, with operators
  `kind:`, `tag:`, `project:`, `due:<7d`, `before:2026-11-01`, quoted phrases.
- **Meaning** — cosine over e5-small embeddings, `query: ` / `passage: ` prefixes.
- **Merged** (default) — reciprocal-rank fusion (k = 60) of both lists, top 50, then a
  small boost for recency and for kind match. Show grouped results: Tasks, Entries,
  Academic.
- Latency: measured query embedding ≈5 ms; brute-force cosine over 10k × 384 floats ≈3 ms;
  the 80 ms budget is dominated by the database read and payload, not the maths.

---

## 9. Google Calendar

### 9.1 Shape

- One secondary calendar, **"Waffle"**, created by the service account and shared to the
  owner's Gmail as **owner** (so it is theirs in the Google UI). Alternative: point at an
  existing calendar the owner shares with the service account.
- The app never renders a calendar. `Today`/`Upcoming`/`Board` are lists; the "whole
  timeline" button opens Google Calendar.
- Mirrored objects:
  | Source | Event |
  |---|---|
  | Task with `due_at` | timed event (or all-day when `due_has_time = 0`) |
  | Recurring task | **one** recurring event (RRULE), not N clones |
  | Class block | recurring weekly event for the term's range |
  | Assessment | all-day event, summary `⚠ <course> — <title>` |
  | Task deadline (optional, default off) | separate all-day event |
- Event summary: `[CODE] title` for course-linked items, `[PROJECT] title` otherwise.
  `colorId` from project colour or priority. Description: notes, priority, deep link
  `waffle://task/<id>`, and `extendedProperties.private.waffleTaskId` + `waffleKind`.

### 9.2 Reminders on events

- Relative reminders (minutes before) map to `reminders.overrides` (max 5 per event).
- Absolute reminders cannot be expressed on an event; they stay in-app (and, later, in the
  phone's local alarms).
- **Default during phases B–C: mirror relative reminders ON** (Google is the only thing
  that can ring the phone). **After Phase C: mirroring OFF by default**; the phone app
  owns reminders, and the calendar is purely visual. A Settings toggle states this in one
  line, and the setup guide says: mute the Waffle calendar on the tablet and laptop if
  Google notifications reach them (the app itself never notifies on those devices).

### 9.3 Sync

- **Direction 1 (push)** — on any write touching a mirrored field, enqueue a sync op
  (coalesced per task, debounced 2 s): create, patch, or delete the event.
- **Direction 2 (pull)** — poll every 5 minutes (and immediately after local writes):
  `events.list` with `syncToken`, `showDeleted=true`, `singleEvents=false`,
  `maxResults=2500`, paginated; store `nextSyncToken`; on `410 Gone`, full resync.
- **Conflict rule**: compare the event's `updated` with the task's `updated_at` and the
  last-known `gcal_events.updated`. If only one side moved, take it. If both moved, the
  newer timestamp wins and the loser is written to `activity` as a `conflict` record.
- **Deletion**: deleting a task deletes its event. Deleting the event in Google clears the
  task's `due_at` (and logs it) — it does **not** delete the task.
- **Completion**: a one-off task's event is deleted; a completed instance of a recurring
  task is removed from the series by deleting that instance (`events.instances` → delete),
  which writes an EXDATE. This is what keeps the phone from ringing for a task already done.
- **Rate budget**: 5-minute polling ≈ 300 requests/day per calendar, far under the 1M/day
  quota. All requests carry exponential backoff on 429/5xx.
- Unmapped events in the Waffle calendar are ignored in v1 (the calendar is app-owned).

### 9.4 Failure behaviour

- No key, no network, revoked access → `gcal_state.status = 'error'` + one quiet line in
  Settings; tasks and reminders keep working; a retry is scheduled with backoff.
- The app is fully usable with Google disconnected; Google is a mirror, not a dependency.

---

## 10. Local intelligence

### 10.0 Process boundary

`waffle-ml` is a **stateless worker**, not a second server. It listens on a **unix socket**
at `data/ml.sock` (no TCP port, no network surface) and speaks newline-delimited JSON:
`{op: "embed"|"transcribe"|"ocr"|"ping", ...}`. It has **no database access at all** — the
host owns `ml_jobs`, sends the work, and writes the returned vectors/text itself, so the
single-writer rule (§7.1) is intact. The host kills the worker after 10 minutes idle and
respawns it on demand; an in-flight job is requeued from `ml_jobs` on restart. In
development and in the AppImage the worker is a child of the server; on the host it is the
`waffle-ml` systemd unit. Tests inject a fake worker adapter, so no test needs ONNX.

### 10.1 Models (sized for the measured host)

| Purpose | Model | Footprint | Notes |
|---|---|---|---|
| Embeddings | `intfloat/multilingual-e5-small` (ONNX, q8) | ≈120 MB | 384-d; covers English + Bangla (verify with a Bangla sample in Phase A) |
| Embeddings (fallback) | `Xenova/bge-small-en-v1.5` | ≈33 MB | if Bangla quality is unacceptable, English-only fallback |
| Voice | `Xenova/whisper-base` (multilingual, 99 languages incl. `bn`) | ≈80 MB | upgradeable to `whisper-small` (~250 MB) in Settings |
| OCR | `tesseract.js` + `eng` + `ben` traineddata | ≈30 MB | WASM, no system package |
| Tier 2 | DeepSeek V4.1 Flash via the existing provider plumbing | — | consented, budgeted, never on the capture path |

Runtime: `@huggingface/transformers` v4 (transformers.js) with the `onnxruntime-node`
backend. Verified: transformers 4.3.2 depends on `onnxruntime-node` 1.30.0, `sharp` 0.35.4
and `@huggingface/tokenizers` 0.2 — three native packages. `onnxruntime-node` ships
**N-API v6** binaries, which are ABI-stable and load inside Electron 44's Node 24. The
**Verified on 2026-11-01 (this machine):** the stack loads and runs inside Electron
44.9.3 / Node 24.22 as well as system Node 26 — 384-d embedding of a short text in
**4.7 ms**, a 50-item batch at **1.9 ms/item**, RSS **≈200 MB** with MiniLM-q8. `sharp`
prints an Electron-Linux compatibility warning at import; we do no image processing on the
host (the browser downscales), so it is not on our path. All three native packages are
`asarUnpack`ed in `electron-builder.yml`, and the WASM backend remains the documented
fallback.

### 10.1a Offline provisioning

Everything the app needs at runtime is either shipped or pre-fetched into
`data/models/` (excluded from backups — it is re-downloadable):

- Embedding + Whisper ONNX files: fetched once from Hugging Face into `data/models/hf/`
  with a progress line in Settings → Waffle → Models; afterwards `TRANSFORMERS_OFFLINE=1`
  and a local cache path so no network call is ever attempted at query time.
- Tesseract: `eng.traineddata` + `ben.traineddata` pre-fetched into
  `data/models/tessdata/`, with `langPath` pointed there. A missing language degrades to
  "OCR unavailable for this language" — never a network fetch mid-capture.
- The whole `data/models/` tree is ~250 MB and is the only part of the data directory that
  is not backed up.

### 10.2 Resource discipline

- ML runs in `waffle-ml.service`: E-cores only, `nice 19`, idle IO, 1.5 GB cap, one job
  at a time, models unloaded after 5 minutes idle, queue persisted so a restart resumes.
- Capture-time work (embed one short text) is allowed immediately; everything else
  (backfill, re-embed, OCR of large images, LLM batches) waits for the nightly window and
  the idle gate.
- Peak worker RSS target ≤ 1.5 GB; the host service ≤ 3 GB. The ERP keeps ≥ 8 GB.
- No GPU in v1.

### 10.3 Tier-2 (DeepSeek) contract

Allowed only when: a key exists, the feature toggle is on, the request is not on the
capture path, and the daily token budget is not exhausted. Each call is recorded with
model, tokens, purpose, and result in `activity` (kind `llm`). Uses: paste-a-blob → tasks,
OCR cleanup, weekly review prose, "explain this entry". Every one of them has a local
off-switch and an honest "not available offline" message.

### 10.4 Vectors

- Stored as `BLOB` (Float32, 384 × 4 bytes = 1.5 KB per entry). 10k entries ≈ 15 MB.
- Search loads vectors in one pass into a preallocated `Float32Array` (rebuilt on write,
  cached in the host process). Cosine over 10k × 384 ≈ 3 ms (measured embedding latency:
  4.7 ms for a short query on the spike above).
- `sqlite-vec` was considered and rejected: it needs a native extension built per
  platform, while brute force is already milliseconds at this scale (and at 50k entries
  it is still ~15 ms).

---

## 11. Clients

### 11.1 Laptop / tablet (browser)

The existing Next app, reached through the listener (HTTP on the tailnet, or HTTPS if Serve
is available). All new surfaces are responsive down to 390 px; the tablet gets the same
layout with a wider two-column board. No OS notifications.

**Offline scope, stated honestly:** a browser is host-served, so its outbox works while a
session is already loaded (writes queue, reads come from the last fetched snapshot). If
the host is unreachable at cold start, a browser shows the connection error and there is no
app. That is accepted for the laptop and tablet, which are on the network when in use. The
phone is different — see below.

### 11.2 Phone (Capacitor APK), Phase C first

- **Stays on Capacitor 7** for Phase C: `@capacitor/local-notifications` 7.0.7,
  `@capacitor/geolocation` 7.1.8, `@capacitor/camera` 7.x (all publish a 7.x line; the
  current 8.x plugins require a Capacitor 8 core migration, which is a separate,
  later decision and buys nothing for notifications).
- **Phase C (notifications first):** `@capacitor/local-notifications`, exact-alarm
  permission flow, notification channels (`reminders`, `due-soon`, `capture`), actions
  **Complete / Snooze 10 min / 1 h / Tomorrow**, a boot receiver that re-arms alarms, and a
  schedule pull (`/api/waffle/schedule?from&to&device`) on every app start and after every
  sync. Local alarms survive the host being off. Completion/snooze POSTs are queued in the
  outbox when offline.
- **Phase C also makes the phone capture offline-safe from cold start.** The launcher
  page (`mobile/www/`, the APK's own `https://localhost` origin) stays usable with the host
  down: it gets a compact capture sheet (text, kind chips, photo later) writing to
  `Preferences` + IndexedDB, a "queued: n" badge, and a "recent" read cache of Today.
  This is the phone's real outbox — the host-served WebView can only queue while loaded.
  It is deliberately **not** a full offline app: no tasks list, no search, no editing.
- **Phase D (the rest):** share-sheet capture, voice capture (native `AudioRecord` → 16 kHz
  WAV → upload → Whisper; no secure-origin dependency), Glance home-screen widget (task
  list + quick add), Quick Settings tile, geofence
  location reminders, camera capture, haptics.
- **Reachability:** the phone runs Tailscale always-on (Android "always-on VPN") for
  off-LAN use; at home the LAN address is preferred. With Tailscale off and away, the app
  still captures into the outbox and shows the cache — degraded, never broken.
- **OriginOS notes:** battery optimisation exemption and "auto-start" permission must be
  granted by the owner; the setup guide walks through it; the app shows a warning when
  exact alarms are not permitted. Test on the physical device in Phase C, not at the end.

### 11.3 Notification rules

- The app sends OS notifications **only** from the phone APK, only for tasks the user
  owns, and never for "you have N overdue" — only specific reminders.
- Snooze presets: 10 min, 1 h, this evening (19:00), tomorrow (09:00). Default snooze is
  a setting.
- Quiet by default outside 07:00–23:00 unless the reminder is P1 or explicitly
  "urgent". (Owner approval needed; see §15, Q3.)

---

## 12. UI

### 12.1 Navigation

```
WAFFLE
  Today            /
  Inbox            /inbox
  Tasks            /tasks
  Memory           /memory
  Academic         /academic
  Projects         /projects  (collapsible list of projects)
  ★ saved views    (pinned, reorderable, hideable)
──── hairline ────
SESSIONS
  [existing teaching/practice list, unchanged]
  Background agents
  Settings
```

`/graph` hosts what `/` hosts today; `/` becomes Today. The old home's composer remains as
the "start a session" action on Today (one gold "Teach me something" row).

### 12.2 Design language

- Every existing rule holds: 4 px rhythm, the type ladder, mono chrome, serif titles,
  no focus rings, settings as a dialog, drawers from the right, notify-then-fetch.
- **Gold** (`--lh-gold: #f5b841`, `--lh-gold-soft: #f5b8411f`, `--lh-gold-line: #f5b84166`)
  is used only for: the capture action, today's date marker, the active nav indicator,
  the pinned star, and the focus ring inside the capture textarea. Never for body text.
- **Priorities** are the only new colour scale: P1 `#e5484d`, P2 `#f76b15`,
  P3 `#3e63dd`, P4 `#6e6e6e` — a 3 px rail or a 6 px dot, nothing larger.
- New primitives follow `components/ui/*` (button, input, tooltip, hint, collapsible).

### 12.3 Surfaces to build

| Component | Responsibility |
|---|---|
| `capture-dialog.tsx` | the global capture overlay, parsed-chip preview, photo/voice, undo |
| `today-view.tsx` | NOW / NEXT / CAPTURED / RESURFACED |
| `inbox-list.tsx` | the chronological log with kind dots and filters |
| `entry-drawer.tsx` | entry detail: body, media, OCR, why, links, tags, history |
| `task-row.tsx` | one task line, shared by every list |
| `task-drawer.tsx` | full task editor |
| `quick-add.tsx` | inline parsed quick add |
| `project-tree.tsx` | projects / sub-projects / sections, with counts |
| `board-view.tsx` | Kanban by section, drag and drop |
| `academic/*` | terms, courses, timetable grid, assessments table, grade card |
| `command-palette.tsx` | ⌘K: capture, navigate, search, complete |
| `search-bar.tsx` | keyword/meaning toggle, grouped results |
| `insights-card.tsx` | this week: completed, captured, overdue trend (no score) |
| `settings/waffle-section.tsx` | capture defaults, collections |
| `settings/calendar-section.tsx` | Google connection + mirror toggles |
| `settings/study-section.tsx` | term dates, grade display |
| `settings/ml-section.tsx` | model choice, budget, device (CPU/GPU) |
| `settings/notifications-section.tsx` | phone device, snooze default, quiet hours |

### 12.4 Keyboard

`Q` quick add · `⌘K` command palette · `⌘⇧Space` capture from anywhere · `G then T/I/M/A`
navigate · `E` edit · `Space` complete · `⌫` delete with undo · `?` help. All registered in
the existing keyboard registry, not ad hoc listeners.

---

## 13. API

Every route is thin and composes `src/server/waffle/*`. All of them are behind the existing
desktop/device gates. Writes accept `Idempotency-Key`.

```
POST   /api/waffle/entries                 GET /api/waffle/entries?kind&collection&q&cursor
GET    /api/waffle/entries/:id             PATCH /api/waffle/entries/:id
DELETE /api/waffle/entries/:id?soft=0|1
POST   /api/waffle/entries/:id/media       DELETE /api/waffle/media/:id
POST   /api/waffle/entries/:id/links       DELETE /api/waffle/entries/:id/links/:to
GET    /api/waffle/search?q&mode&types

GET    /api/waffle/tasks?view&project&label&q&cursor
POST   /api/waffle/tasks                   GET/PATCH/DELETE /api/waffle/tasks/:id
POST   /api/waffle/tasks/:id/complete      POST /api/waffle/tasks/:id/snooze
POST   /api/waffle/tasks/:id/move          POST /api/waffle/tasks/bulk
GET    /api/waffle/projects  POST /api/waffle/projects  PATCH/DELETE /api/waffle/projects/:id
GET    /api/waffle/sections  POST /api/waffle/sections  PATCH/DELETE /api/waffle/sections/:id
GET    /api/waffle/tags      POST /api/waffle/tags
GET    /api/waffle/views     POST /api/waffle/views     PATCH/DELETE /api/waffle/views/:id
GET    /api/waffle/reminders?task                POST/PATCH/DELETE /api/waffle/reminders/:id
GET    /api/waffle/schedule?from&to&device       POST /api/waffle/ack
GET    /api/waffle/notifications?since

GET    /api/waffle/academic/terms|courses|blocks|assessments|readings|lectures
POST/PATCH/DELETE the same paths
GET    /api/waffle/academic/grade/:courseId

GET    /api/waffle/calendar/status  POST /api/waffle/calendar/connect
POST   /api/waffle/calendar/sync    DELETE /api/waffle/calendar/connect
GET    /api/waffle/ml/status        POST /api/waffle/ml/reindex
```

New SSE fact: `waffle-changed` (payload-free). It is additive to the fixed vocabulary and
recorded as a deviation; clients refetch the surface they have open.

---

## 14. Security, privacy, failure

- Data stays on the host. Keys stay on the host. The only outbound traffic is Google
  Calendar (owner-requested) and DeepSeek/vision calls that are individually approved.
- Google service-account key at `data/google/service-account.json`, mode `600`, never
  logged, never sent to a client. The service account can only see the Waffle calendar and
  whatever the owner shares with it.
- **One browser door.** All browser traffic is authenticated by the listener before it can
  reach Next; there is no unauthenticated `/api/*` path and no "loopback means trusted"
  assumption. Device tokens are per-device and revoked in Settings; a revoked device can
  read neither the API nor the schedule. The Electron window is the only other door, and it
  is host-local.
- **Two deployments, one schema.** Single-machine (AppImage, its own data dir) and
  multi-device (the host service) never share a data directory, so there is never a second
  writer or a second truth.
- The capture endpoint is the only write that must never fail; it is also the only one
  that answers from the outbox when offline.
- Failure surfaces: a capture that could not sync stays in the outbox with a visible
  count; Google errors are one quiet line; an ML failure never blocks a user action.
- Logging: request lines without titles; a title never appears in the server log.

---

## 15. Open decisions (need your answer before the plan is final)

| # | Question | Recommendation |
|---|---|---|
| Q1 | **Google auth**: service account (one-time Google Cloud project + JSON key) or OAuth click-to-connect? | service account (no token expiry, headless-safe) |
| Q2 | **Phases B–C notifier**: Google Calendar reminders will also ring the tablet/laptop if that calendar is installed there. Accept temporarily (mute those devices), or no phone notifications until the APK? | accept, with the setup note |
| Q3 | **Quiet hours** (07:00–23:00, P1 exempt): include? | yes, it is one setting |
| Q4 | **Location reminders (R5)**: needs background location + geofencing in the APK, and OriginOS may kill it. Implement last (Phase D), and only after the basic notifications are proven? | yes, Phase D last |
| Q5 | **Not in your list but needed**: `M1` (the log itself), `M8` (weekly resurface), `M12`/`N10` (backup + Todoist CSV import). Include? Backup = DB + JSON ledgers + media, excluding `auth.json` (keys re-entered after a restore). | yes to all three; backup especially |
| Q6 | **Bangla**: is any of the academic content Bangla? (decides whether we spend effort on `ben` OCR + `bn` Whisper + a Bangla embedding check) | **answered 2026-11-01:** academics are English; Bangla only when the owner *speaks* it. So: `whisper-base` multilingual (Bengali included), `eng` OCR only, FTS keeps Bangla text searchable, embeddings stay multilingual anyway |
| Q7 | **Data migration**: copy the current 34-node library + settings/keys from this CachyOS machine to the host, or start the host empty? | **answered 2026-11-01:** no migration — the host starts empty and the owner relaunches/regenerates what is needed |
| Q8 | **Confirm the dev flow**: build and prove everything on this CachyOS machine first, then deploy to the ASUS, then phone? | yes (that is how I read your step 2) |
| Q9 | **Doors**: the host's own browser pairs like any other device; the Electron window is the only unpaired door; the AppImage stays single-machine mode (never a second host). Accept? | yes — it is the only model with one truth |
| Q10 | **Offline scope**: browsers queue only while loaded (no cold-start offline); the phone gets a bundled offline capture sheet in Phase C. Accept? | yes — a full offline shell is a separate project |

**Answers:** Q6 and Q7 were answered explicitly on 2026-11-01; Q8 was confirmed. Q1–Q5 and
Q9–Q10 were accepted as written defaults when the owner said "heres how I want you to
structure the whole task" — Q4 is additionally confirmed by the approved feature list
(R5 = location reminders, Phase D). Q2's practical consequence stands: the owner must set
the Waffle calendar's notifications to **None** on the tablet and laptop, so only the X200
Pro rings.

---

## 16. Phases (high level; the task plan follows approval)

| Phase | Scope | Proof |
|---|---|---|
| **A — Foundation (on this machine)** | remote-gate fix + the single-door model; SQLite module + migrations + full backup; unified search index; `waffle-changed`; capture dialog + outbox; Inbox + entry drawer; OCR; audio + Whisper; the unix-socket ML worker with a fake adapter; host-service packaging | gates green; capture queues and syncs; search finds a photo by its OCR text; the real embedding model runs through the worker inside Electron |
| **B — Host cutover + the engine** | deploy to the ASUS under systemd with limits; pairing for laptop + tablet + host browser; projects/sections/labels/priorities; tasks, recurrence, reminders, scheduler; Google Calendar two-way; Today/Tasks/Board; academic tracker + linkage rules; insights | a real week of use on the host; a Google event moved by hand moves the task; the ERP is unaffected (load, memory, disk); a tablet pairs and syncs |
| **C — Phone notifications** | APK: the bundled offline capture sheet; local alarms, exact-alarm flow, actions, boot re-arm, schedule pull, outbox for acks; turn Google reminder mirroring off | a reminder rings on the X200 Pro with the host powered off; a capture made in that state syncs when it returns |
| **D — Phone rest** | share sheet, native voice recording, Glance widget, QS tile, geofences, camera, mobile polish | capture from the lock screen in under 10 s; a location reminder fires |
| **E — Hardening** | backup/restore drill on a clean directory, migration script + docs, restore-on-new-hardware test, docs/waffle.md #16+, HANDOFF update, refreshed AppImage (single-machine mode) + APK | a restore on a fresh machine, from backup, documented; both artifacts install |

---

## 17. Risks

| Risk | Mitigation |
|---|---|
| Google OAuth/token expiry, API changes | service account; polling not webhooks; backoff; app works disconnected |
| Two truths (AppImage and host) | separate data dirs by contract; client-mode is M5 and out of scope; the docs say plainly which one is the host |
| Backups sitting on the same disk as the data | `WAFFLE_BACKUP_DIR` documented for an external disk/NAS; the restore drill proves the snapshot, not the off-siting |
| `tailscale serve` unavailable or refused | Serve is optional; the tailnet speaks HTTP inside WireGuard; voice uses the native recorder, so no secure browser context is required |
| Google Calendar clutter | one calendar, project prefixes, hard deletes on completion, no custom grid |
| OriginOS kills alarms/geofences | exact-alarm permission flow, boot receiver, battery-exemption guide, test on device in Phase C |
| Tailscale is currently DERP-relayed (60–90 ms) | optimistic UI + outbox; LAN fast-path; the UI never blocks on the network |
| ML competes with the ERP | E-cores only, 1.5 GB cap, idle gate, nightly window, no GPU |
| `onnxruntime-node` fails inside Electron | **retired 2026-11-01** — measured working in Electron 44.9.3 (see §10.1); WASM backend remains a fallback |
| Bangla quality (OCR/STT/embeddings) | measure on a real sample; keep the English path unaffected; fallback model |
| Recurrence edge cases (`every!`, DST, month ends) | pure expander with an injected clock and a table-driven test suite |
| GCal two-way conflicts | per-field LWW with timestamps, conflicts recorded, event ↔ task mapping by private extended property |
| Schema churn during build | migrations from day one; backup before every upgrade |
| Scope: the academic tracker is a product in itself | courses + assessments + timetable in Phase B; grades/readings/lectures in Phase B too, but visually minimal |

---

## 18. What is left to the builder (after approval)

- The exact visual composition of Today and the capture dialog (this doc sets the
  structure, not the pixel layout).
- The precise parser grammar beyond the listed shapes.
- The exact event/task conflict policy edge cases (it is specified; the tests will pin it).
- The Glance widget layout, the QS tile, the share-target activity.
- Model benchmarks on the real host, and the final choice between e5-small and
  bge-small if Bangla is not needed.
- The migration tooling details and the systemd unit text.
