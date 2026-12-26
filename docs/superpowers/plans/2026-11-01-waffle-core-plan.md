# Waffle Core Implementation Plan

> **For agentic workers:** this plan is executed by fresh DeepSeek Harness instances, one
> segment at a time, using the prompts in `docs/superpowers/prompts/`. Each executor reads
> `docs/superpowers/progress/waffle-core-progress.md` first, does only its own segment's
> unfinished tasks, and updates that file before it stops. Steps use checkbox syntax.

**Goal:** Add a memory bank, a Todoist-grade task engine with phone-only reminders, a full
academic tracker, and a two-way Google Calendar mirror to LearnHarness Waffle — host-owned,
offline-tolerant at capture, and resource-capped beside an ERP server.

**Architecture:** One host process owns a new SQLite database (`data/waffle.db`, WAL,
single writer) beside the existing JSON ledgers. Pure logic lives in `src/core/waffle/*`;
all SQL lives in `src/server/waffle/*`; routes are thin compositions; clients (browser and
Capacitor APK) are windows onto the host with a local outbox. A stateless ML worker on a
unix socket does embeddings, OCR and speech; the host writes every row.

**Tech Stack:** Next.js 16 / React 19 / Tailwind 4, `node:sqlite` (FTS5), the existing
Electron 44 shell, `@huggingface/transformers` v4 + `onnxruntime-node`, `tesseract.js`,
Capacitor 7 + 7.x plugins, Google Calendar REST API v3 (service account).

**Spec:** `docs/superpowers/specs/2026-11-01-waffle-core-design.md` (read it; this plan
argues from it).

## Global Constraints

- **Paths are relative to the app repo** `/home/waffle/learnharness-rebuild/app` unless
  stated otherwise. The mobile repo is `/home/waffle/learnharness-rebuild/mobile`.
- **Node 26 for every gate:** `export PATH="$HOME/tools/node26/bin:$PATH"` before any
  command. Project binaries come from `node_modules` (`node node_modules/typescript/bin/tsc`,
  `node node_modules/eslint/bin/eslint.js`, `node node_modules/tsx/dist/cli.mjs`).
- **Gates, every commit:** `tsc --noEmit` 0 errors, `eslint .` 0 errors, full suite green.
  Known pre-existing flake: `tests/chatgpt-auth.test.ts:614` under load (rerun the file
  alone before diagnosing).
- **Pure core:** `src/core/waffle/*` has no React, no IO, no imports outside `src/core`.
  Clock, randomness, timezone and ids are injected.
- **One writer:** only the host process opens `waffle.db`. The ML worker has no DB access.
- **Every mutation** writes an `activity` row and emits `waffle-changed` (notify-then-fetch).
- **Every write route** accepts `Idempotency-Key`; a repeat returns the first result.
- **All timestamps are ISO-8601 UTC.** Local scheduling uses `Asia/Kuala_Lumpur` unless the
  task says otherwise.
- **New runtime dependencies need owner approval**, recorded in the progress report. The
  pre-approved set: `@huggingface/transformers`, `onnxruntime-node` (transitive),
  `tesseract.js`, and Capacitor `7.x` plugins. Nothing else.
- **Never read, print or copy** `auth.json`, `chatgpt-credentials.json`, or the Google
  service-account key.
- **Never touch** `~/.config/LearnHarness` (the upstream install) or the owner's live data
  during development: tests set `LH_DATA_DIR` to a `mkdtempSync` directory **before the
  first import**.
- **Every deviation** from the design or from upstream lands in `docs/waffle.md` (#16+)
  **in the same commit**.
- **Mobile** stays on Capacitor 7 and 7.x plugins; no `compileSdk` bump without a recorded
  decision.
- **UI law:** reuse the existing tokens, 4 px rhythm, mono chrome, no focus rings. Gold
  (`#f5b841`) only for the five surfaces in design §12.2. Priority colours only as a 3 px
  rail or 6 px dot.
- **Tests are hermetic:** temp data dir, temp DB, no network except a loopback stub.

## Review Focus

The five ways this will break that no single task's test naturally covers — each gets its
test in the owning task:

1. **Capture while the host is unreachable** — the outbox drains without duplicating and
   without losing order (Task 06.4, 19.2).
2. **A task with a reminder but no due time, and a task with a due time but no reminder** —
   both must behave (Task 11.2).
3. **Recurrence at month ends and `every!` completed late** — 31 Jan monthly, 29 Feb
   yearly, an overdue completion-based task (Task 04.2, 04.3).
4. **Non-ASCII and token-shaped text** — Bangla titles, `C#`, `user@host`, `!` at the end of
   a sentence, `#1` as a number (Task 03.3, 05.2).
5. **A Google event moved or deleted while the app was offline** — the next poll must not
   lose the task and must not resurrect the old time (Task 12.4).

---

## Segment map

| # | Segment | Prompt | Depends on |
|---|---|---|---|
| 01 | Doors: the listener injects the host secret | `prompts/01-doors.md` | — |
| 02 | Data layer: config, DB, migrations, backup, settings | `prompts/02-data-layer.md` | 01 |
| 03 | Parser: natural-language capture | `prompts/03-parser.md` | 02 |
| 04 | Recurrence and reminder time | `prompts/04-recurrence.md` | 03 |
| 05 | Capture and log API | `prompts/05-capture-api.md` | 02, 03 |
| 06 | UI foundation, capture dialog, inbox, drawer, outbox | `prompts/06-capture-ui.md` | 05 |
| 07 | Media storage and upload | `prompts/07-media.md` | 05, 06 |
| 08 | ML worker: embeddings, OCR, speech | `prompts/08-ml-worker.md` | 02, 07 |
| 09 | Task engine API | `prompts/09-task-api.md` | 02, 04 |
| 10 | Task UI: Today, tasks, board, drawers | `prompts/10-task-ui.md` | 06, 09 |
| 11 | Scheduler, reminders, notification outbox | `prompts/11-scheduler.md` | 09 |
| 12 | Google Calendar | `prompts/12-google-calendar.md` | 09, 11 |
| 13 | Academic domain and API | `prompts/13-academic-api.md` | 09 |
| 14 | Academic UI | `prompts/14-academic-ui.md` | 10, 13 |
| 15 | Search: keyword, semantic, UI | `prompts/15-search.md` | 05, 08, 09, 13 |
| 16 | Insights and resurfacing | `prompts/16-insights.md` | 10, 11 |
| 17 | Host deployment and cutover | `prompts/17-deployment.md` | 11, 12 |
| 18 | Android notifications | `prompts/18-android-notifications.md` | 11, 17 |
| 19 | Android offline capture, share, voice | `prompts/19-android-capture.md` | 18 |
| 20 | Android widget, tile, geofence | `prompts/20-android-widgets.md` | 19 |
| 21 | Hardening, docs, artifacts | `prompts/21-hardening.md` | 11–20 |

---

## Segment 01 — Doors

**Why:** every phone/tablet feature is unreachable until the listener's forwarded requests
satisfy `proxy.ts`. This is one bug, one test, one doc entry.

### Task 01.1 — the listener injects the host's desktop secret

**Files:**
- Modify: `src/server/remote-access.ts` (`proxy()`, near the header rewrite at ~line 551)
- Modify: `tests/remote-access-proxy.test.ts`

**Interfaces:**
- Consumes: `process.env.LH_DESKTOP_API_SECRET` (read **at call time**, not module load).
- Produces: every request the listener forwards carries `x-learnharness-desktop` when the
  secret is set and ≥64 chars; the inbound value is always stripped first.

- [ ] **Step 1: failing tests.** In `tests/remote-access-proxy.test.ts`, set
  `process.env.LH_DESKTOP_API_SECRET = "s".repeat(64)` in `before` (restore in `after`).
  Add three cases:
  - authenticated `GET /api/graph` → the stub saw the header exactly equal to the secret;
  - unauthenticated `POST /api/pair` with a valid pairing token → the stub saw it too;
  - an inbound forged `x-learnharness-desktop: forged` is replaced, never passed through.
- [ ] **Step 2: run and watch them fail** —
  `NODE_ENV=test node node_modules/tsx/dist/cli.mjs --test tests/remote-access-proxy.test.ts`
  Expected: the three new assertions fail with `undefined`.
- [ ] **Step 3: implement.** In `proxy()`, after `delete headers["x-learnharness-desktop"]`,
  set it from the env when the secret is valid. Do not branch on the path: the pairing door
  is validated by the route it forwards to, and every other path is already authenticated.
- [ ] **Step 4: run the file, then the gates.**
- [ ] **Step 5: commit** — `waffle(core): forward the host secret on authenticated remote traffic`.

### Task 01.2 — record the door model

**Files:** Modify `docs/waffle.md` (append row #16).

- [ ] Add deviation #16: "the remote listener forwards the host's desktop capability secret
  after device/pairing authentication; inbound values are stripped; a browser reaches Next
  only through the listener." Reasoning: `proxy.ts` gates every `/api/*`; the M3 listener
  stripped the header, so packaged remote traffic 403'd (including `/api/pair`).
- [ ] Commit with Task 01.1 or immediately after.

**Segment acceptance:** the proxy suite is green with and without the env secret; a manual
recorded note in the progress report says "listener forwards the secret; packaged door
verified by test".

---

## Segment 02 — Data layer

### Task 02.1 — paths, database module, migration runner

**Files:**
- Modify: `config.ts` (add `WAFFLE_DB_FILE`, `WAFFLE_MEDIA_DIR`, `WAFFLE_BACKUP_DIR`,
  `WAFFLE_MODELS_DIR`, all under `PATHS.data`)
- Create: `src/server/waffle/db.ts`, `src/server/waffle/migrations.ts`
- Create: `tests/waffle-db.test.ts`

**Interfaces:**
```ts
// src/server/waffle/db.ts
export function waffleDb(): DatabaseSync;            // globalThis singleton; opens + migrates once
export function migrate(db: DatabaseSync): void;     // forward-only, transactional
export function withTx<T>(db: DatabaseSync, fn: () => T): T;
export function resetWaffleDbForTest(): void;        // close + clear the singleton
// src/server/waffle/migrations.ts
export const SCHEMA_VERSION: number;
export const MIGRATIONS: readonly { version: number; sql: string }[];
```
- [ ] **Step 1: failing test** — temp `LH_DATA_DIR`; `waffleDb()` creates the file; running
  `migrate` twice is a no-op; `PRAGMA journal_mode` is `wal`; `schema_migrations` holds
  `SCHEMA_VERSION`; `select sqlite_version()` and `sqlite_compileoption_used('ENABLE_FTS5')`
  prove FTS5; an unknown `schema_migrations` version above `SCHEMA_VERSION` throws
  `new Error("waffle schema is newer than this build")`.
- [ ] **Step 2: run, fail.**
- [ ] **Step 3: implement.** `DatabaseSync(path)` (no extension load, so no
  `allowExtension`). Pragmas: `journal_mode=WAL`, `synchronous=NORMAL`,
  `busy_timeout=5000`, `foreign_keys=ON`, `mmap_size=67108864`. Create the data/media/
  backup dirs on open. The singleton lives on `globalThis` (fork law).
- [ ] **Step 4: run, pass, gates, commit** — `waffle(core): waffle sqlite module and migrations`.

### Task 02.2 — schema v1

**Files:** Modify `src/server/waffle/migrations.ts` (migration 1);
create `tests/waffle-schema.test.ts`.

**Interfaces:** Produces every table/index in design §7.2, including `search_index` and
`search_fts` with `tokenize="unicode61 remove_diacritics 0"`, and the partial index
`reminders(next_fire_at) WHERE enabled = 1`.

- [ ] **Step 1: failing schema test** — assert each table exists with the expected columns
  (a table-driven list), the FTS5 table exists and a row inserted through `search_index`
  with `insert into search_fts(search_fts) values('rebuild')` is findable, and
  `UNIQUE(owner_type, owner_id)` on `search_index` rejects a duplicate.
- [ ] **Step 2: run, fail.**
- [ ] **Step 3: write migration 1** as one `sql` string (multiple statements).
- [ ] **Step 4: run, pass, gates, commit** — `waffle(core): waffle schema v1`.

### Task 02.3 — backup and restore primitives

**Files:** Create `src/server/waffle/backup.ts`; create `tests/waffle-backup.test.ts`.

**Interfaces:**
```ts
export interface BackupResult { dir: string; dbBytes: number; files: string[] }
export function runBackup(opts: { now: Date; dataDir: string; backupDir?: string }): BackupResult;
export function pruneBackups(backupDir: string, now: Date, daily?: number, monthly?: number): string[];
```
Inside: `VACUUM INTO` the DB snapshot; copy `graph/`, `chats/`, `settings.json`,
`remote-access.json` with **line validation** (a trailing partial JSONL line is dropped and
reported); hardlink-mirror `media/`; never copy `auth.json` or `models/`.

- [ ] **Step 1: failing test** — seed a temp data dir with a real db, a JSONL file whose last
  line is truncated mid-object, a media file, `auth.json`, and `models/x`. Run
  `runBackup`; assert the snapshot opens, the truncated line is absent, the media file is
  hardlinked (same inode), `auth.json`/`models` are absent, and `pruneBackups` keeps 14
  daily + 6 monthly.
- [ ] **Step 2: run, fail.**
- [ ] **Step 3: implement** (sync fs, no framework, same idioms as `src/store/*`).
- [ ] **Step 4: run, pass, gates, commit** — `waffle(core): database backup with validated json stores`.

### Task 02.4 — the `waffle` settings block

**Files:** Modify `src/core/settings.ts` (interface, factory, sanitizer, resolver);
create `tests/settings-waffle.test.ts`.

**Interfaces:** `WaffleSettings` exactly as design §7.5; `FACTORY_SETTINGS.waffle`; the
sanitizer clamps `defaultReminderOffsetMin` 0–1440, `snoozeDefaultMin` 1–1440, quiet-hour
strings to `HH:MM`, `dailyTokenBudget` 0–1_000_000, unknown keys preserved.

- [ ] **Step 1: failing tests** — defaults resolve; a partial record resolves; bad values
  clamp; unknown keys survive; an old record without `waffle` still resolves.
- [ ] **Step 2: run, fail.**
- [ ] **Step 3: implement** in the existing style (one sanitizer function per section).
- [ ] **Step 4: run, pass, gates, commit** — `waffle(core): the waffle settings section`.

---

## Segment 03 — Parser (`src/core/waffle/nlp.ts`, `capture.ts`, `types.ts`)

**Why:** one parser feeds the capture box, Quick Add and the API. It is pure, clock-injected
and table-tested. Nothing else may re-implement date words.

### Task 03.1 — types and ids

**Files:** Create `src/core/waffle/types.ts`, `src/core/waffle/ids.ts`,
`tests/waffle-ids.test.ts`.

**Interfaces:**
```ts
export type EntryKind = "solution" | "preference" | "note" | "win" | "capture";
export type OwnerType = "entry" | "task" | "course" | "assessment" | "reading" | "lecture";
export interface Entry { /* design §7.2 columns, camelCase */ }
export interface Task { /* … */ }
export interface Reminder { /* … */ }
export function newId(now: number, rand?: () => number): string;   // sortable base32
export function orderKey(a: string | null, b: string | null): string;
```
- [ ] **Step 1: failing test** — `newId` sorts lexicographically by time; `orderKey(null,
  null)` returns a middle key; inserting between two keys always yields `a < k < b` over
  200 random insertions.
- [ ] **Step 2: run, fail.** **Step 3: implement.** **Step 4: pass, gates, commit.**

### Task 03.2 — date parsing

**Files:** Create `src/core/waffle/nlp.ts`; create `tests/waffle-nlp-dates.test.ts`.

**Interfaces:**
```ts
export interface ParseContext { now: Date; timeZone: string; projects: {id:string;name:string}[]; labels: {id:string;name:string}[]; smartDates: boolean }
export interface ParsedToken { kind: "date"|"time"|"recurrence"|"priority"|"project"|"label"; start: number; end: number; value: string }
export interface ParsedCapture { title: string; kind: EntryKind; dueAt: string | null; dueHasTime: boolean; recurrenceRule: string | null; recurrenceMode: "fixed"|"completion"|null; priority: 1|2|3|4; projectId: string | null; labelIds: string[]; reminderOffsetMin: number | null; tokens: ParsedToken[] }
export function parseCapture(text: string, ctx: ParseContext): ParsedCapture;
```
Supported date words (exact list in design §8.2): `today`, `tonight`, `tomorrow`, `tmrw`,
weekday names + abbreviations, `next <weekday>`, `this <weekday>`, `<month> <day>`,
`<day> <month>`, `YYYY-MM-DD`, `D/M`, `D/M/YYYY`, `in N days|weeks|months`, `end of month`,
`the Nth`.

- [ ] **Step 1: failing table test** — ~25 rows; e.g. now = Wed 2026-11-04 09:00 +08:
  `"call the dentist tomorrow"` → due 2026-11-05 (all-day), title `call the dentist`;
  `"next friday"` on a Friday → +7 days, not today; `"12/11"` → 12 Nov (D/M);
  `"in 3 weeks"` → 25 Nov.
- [ ] **Step 2: run, fail.**
- [ ] **Step 3: implement** — a single left-to-right scanner over word boundaries, longest
  match first, no regex union across the whole string. Build the local date in the context
  timezone using `Intl.DateTimeFormat` parts (no `Date.parse` of local strings).
- [ ] **Step 4: run, pass, gates, commit.**

### Task 03.3 — time, priority, project, label, title rebuild

**Files:** Modify `src/core/waffle/nlp.ts`; create `tests/waffle-nlp-tokens.test.ts`.

- [ ] **Step 1: failing tests** — `"pay rent tomorrow at 5pm"` → due 17:00,
  `dueHasTime: true`, title `pay rent`; `"standup 9:30am !2 #work @admin"` → priority 2,
  project matched by name (case-insensitive), label matched, title `standup`;
  `"fix C# bug"` leaves `C#` intact; `"mail user@host"` leaves the address; `"wow!"` keeps
  the exclamation; `"#1 priority"` is not a project; `"دمعة"`/Bangla text is untouched;
  token spans index the original string exactly.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 03.4 — recurrence detection

**Files:** Modify `src/core/waffle/nlp.ts`; create `tests/waffle-nlp-recurrence.test.ts`.

Translations to RRULE (the recurrence engine is segment 04):
`every day`→`FREQ=DAILY`, `every weekday`→`FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR`,
`every mon,wed`→`BYDAY=MO,WE`, `every 2nd tue`→`FREQ=MONTHLY;BYDAY=2TU`,
`every 3 weeks`→`FREQ=WEEKLY;INTERVAL=3`, `every 12 hours`→`FREQ=HOURLY;INTERVAL=12`,
`every last day of month`→`FREQ=MONTHLY;BYMONTHDAY=-1`, `every! 2 days`→completion mode,
`starting <date>`→`DTSTART`, `until <date>`→`UNTIL`, `for 3 weeks`→`COUNT`.

- [ ] **Step 1: failing table test** — 18 rows: phrase → rule + mode + dtstart/until.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 03.5 — classification and `buildCapture`

**Files:** Create `src/core/waffle/capture.ts`; create `tests/waffle-capture.test.ts`.

**Interfaces:**
```ts
export function classify(text: string, chip: EntryKind | null, parsed: ParsedCapture): { kind: EntryKind; actionable: boolean };
export function buildCapture(input: { text: string; chip?: EntryKind | null; ctx: ParseContext }): { parsed: ParsedCapture; kind: EntryKind; actionable: boolean };
```
Rules: an explicit chip wins; otherwise "why I liked/ I love / favourite" → preference;
"fixed/solved/works now" → solution; a date/time/recurrence/priority → task; else capture.
`actionable` is true when the chip is `capture` but a date/priority exists, or the chip is
absent and a date/priority exists.

- [ ] **Step 1: failing tests** — the four classifications, the actionable matrix (chip ×
  parsed date), and an idempotent title (parsing an already-clean title changes nothing).
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

---

## Segment 04 — Recurrence and reminder time

### Task 04.1 — RRULE subset parser

**Files:** Create `src/core/waffle/recurrence.ts`; create `tests/waffle-rrule-parse.test.ts`.

**Interfaces:**
```ts
export interface RRule { freq: "HOURLY"|"DAILY"|"WEEKLY"|"MONTHLY"|"YEARLY"; interval: number; byDay?: { ordinal?: number; weekday: number }[]; byMonthDay?: number[]; byMonth?: number[]; count?: number; until?: string }
export function parseRule(rule: string): RRule;      // throws on unknown parts
export function serializeRule(r: RRule): string;
```
- [ ] **Step 1: failing tests** — round-trip 10 rules; rejects `FREQ=SECONDLY`, a bad
  `BYDAY`, `COUNT` with `UNTIL`.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 04.2 — fixed-schedule expansion

**Files:** Modify `src/core/waffle/recurrence.ts`; create `tests/waffle-recurrence.test.ts`.

**Interfaces:**
```ts
export function nextOccurrence(rule: string, mode: "fixed"|"completion", after: Date,
  opts: { dtstart: string; timeZone: string; completedAt?: Date }): Date | null;
export function occurrences(rule: string, from: Date, to: Date,
  opts: { dtstart: string; timeZone: string; limit?: number }): Date[];
```
- [ ] **Step 1: failing table test** — month-end (31 Jan + monthly = 28/29 Feb, then 31 Mar),
  leap-year yearly, `+1MO`/`-1FR`, weekly `MO,WE,FR`, `COUNT` exhaustion, `UNTIL` inclusive,
  hourly across midnight, weekly interval 3, and "strictly after `after`" semantics.
- [ ] **Step 2–4:** fail, implement (local-date arithmetic via `Intl` parts, never
  `setMonth` overflow), pass, gates, commit.

### Task 04.3 — completion-based expansion

**Files:** Modify `src/core/waffle/recurrence.ts`; extend `tests/waffle-recurrence.test.ts`.

- [ ] **Step 1: failing tests** — `every! 3 days` completed 2 days late → next = completion
  + 3 days; `every! weekday` completed Saturday → Monday; overdue fixed task completed today
  → tomorrow (not today); completion mode never returns a date ≤ completion.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 04.4 — `nextFire` for every reminder kind

**Files:** Create `src/core/waffle/reminder-time.ts`; create `tests/waffle-reminder-time.test.ts`.

**Interfaces:**
```ts
export function nextFire(reminder: Reminder, task: Task | null, after: Date, timeZone: string): Date | null;
```
Rules: absolute → the trigger; relative → due − offset (null if the task has no due time);
recurring → the reminder's own RRULE expanded from `after`; location → null on the host
(the phone owns geofences); snoozed → `snoozed_until` wins.

- [ ] **Step 1: failing table test** — all four kinds, snooze precedence, a relative
  reminder on an all-day task (fires at the default reminder offset from 00:00? **No** —
  returns null and the task falls back to an all-day reminder at 09:00 local, which the
  test pins), and a disabled reminder (null).
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

---

## Segment 05 — Capture and log API

### Task 05.1 — entries store and idempotency

**Files:** Create `src/server/waffle/entries.ts`, `src/server/waffle/idempotency.ts`;
create `tests/waffle-entries.test.ts`.

**Interfaces:**
```ts
export function createEntry(input: { text: string; chip?: EntryKind | null; source?: string;
  idempotencyKey: string; deviceId?: string; now?: Date }): { entry: Entry; task: Task | null; parsed: ParsedCapture };
export function listEntries(q: { cursor?: string; limit?: number; kind?: EntryKind; collectionId?: string }): { entries: Entry[]; next: string | null };
export function getEntry(id: string): Entry | null;
export function updateEntry(id: string, patch: Partial<Pick<Entry, "title" | "body" | "why" | "collectionId">>): Entry;
export function deleteEntry(id: string, opts?: { hard?: boolean }): void;
export function applyIdempotent<T>(key: string, deviceId: string | null, fn: () => T): T;
```
- [ ] **Step 1: failing tests** — create writes an entry; a second call with the same key
  returns the identical row and does not duplicate; cursor pagination is stable; soft delete
  sets `archived_at`, hard delete removes the row and its `search_index` row.
- [ ] **Step 2–4:** fail, implement (one transaction per write, `activity` row, emit), pass,
  gates, commit.

### Task 05.2 — capture creates the linked task

**Files:** Modify `src/server/waffle/entries.ts`; modify `src/server/waffle/search-index.ts`
(created here); create `tests/waffle-capture-api.test.ts`.

- [ ] **Step 1: failing test** — "call the dentist tomorrow 5pm" creates one entry
  (`kind: "capture"`) and one task (`dueAt` 17:00, `entryId` set, priority 4); a preference
  creates no task; undo removes both; the entry's title still holds the words minus tokens;
  Bangla text round-trips byte-identically.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 05.3 — routes and the search index

**Files:** Create `app/api/waffle/entries/route.ts`, `app/api/waffle/entries/[id]/route.ts`,
`src/server/waffle/search-index.ts`; modify `src/core/events.ts` (add `waffle-changed` +
`SERVER_EVENT_TYPES`); create `tests/waffle-entries-route.test.ts`.

**Interfaces:**
```ts
// search-index.ts
export function indexRow(r: { ownerType: OwnerType; ownerId: string; title: string; body: string; extra: string }): void;
export function removeRow(ownerType: OwnerType, ownerId: string): void;
export function rebuildSearchIndex(): number;
export function searchKeyword(q: string, opts?: { types?: OwnerType[]; limit?: number }): Array<{ ownerType: OwnerType; ownerId: string; score: number }>;
```
Routes: `POST` requires `Idempotency-Key` (400 without), returns `{entry, task, parsed}`;
`GET` list with `?cursor&limit&kind`; `[id]` `GET/PATCH/DELETE` (`?soft=0` for hard).
- [ ] **Step 1: failing test** — hermetic `LH_DATA_DIR` before import; POST twice with one
  key → one row; GET returns it; a `waffle-changed` listener fires (spy via
  `src/core/events.ts`); keyword search finds a body word; DELETE hard removes the index row.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

---

## Segment 06 — UI foundation, capture, inbox, outbox

### Task 06.1 — gold tokens, nav block, route move

**Files:** Modify `app/globals.css`, `components/sidebar.tsx`, `app/page.tsx`;
create `app/graph/page.tsx`, `components/waffle/nav.tsx`,
`components/waffle/empty-surface.tsx`; create `tests/waffle-nav.test.tsx`.

- [ ] **Step 1: failing render test** — the nav renders Today/Inbox/Tasks/Memory/Academic in
  that order with the gold active indicator, and the graph home is reachable at `/graph`
  (assert the page module's component, not the route).
- [ ] **Step 2–4:** fail, implement (tokens `--lh-gold`, `--lh-gold-soft`, `--lh-gold-line`,
  `--lh-p1..p4`; `/` becomes a Today placeholder; the old home moves), pass, gates, commit.

### Task 06.2 — capture dialog

**Files:** Create `components/waffle/capture-dialog.tsx`, `components/waffle/type-chips.tsx`,
`lib/outbox.ts`; create `tests/capture-dialog.test.tsx`, `tests/outbox.test.ts`.

- [ ] **Step 1: failing tests** — the dialog renders chips + a mono preview line from
  `parseCapture`; Enter saves; Escape closes; an outbox-only save renders a `pending` badge;
  undo removes it. Outbox: FIFO drain, retry with the same key, survives a simulated reload
  (serialize/deserialize).
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 06.3 — inbox and entry drawer

**Files:** Create `components/waffle/inbox-list.tsx`, `components/waffle/entry-drawer.tsx`;
create `app/inbox/page.tsx`, `app/memory/page.tsx`; create `tests/inbox-list.test.tsx`.

- [ ] **Step 1: failing tests** — rows render date, title, kind dot, why line; grouping by
  day; the drawer shows body/why/tags; a task badge appears for linked tasks.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 06.4 — outbox drain and offline badge

**Files:** Modify `components/waffle/capture-dialog.tsx`, `lib/outbox.ts`; create
`components/waffle/offline-badge.tsx`, `tests/outbox-drain.test.ts`.

- [ ] **Step 1: failing tests** — a failed POST keeps the item and retries with backoff; a
  duplicate key is safe; drain order is preserved; the badge shows the queued count and
  disappears at zero; a 4xx (validation) does not retry forever (parked with a message).
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

**Segment acceptance:** with the server stopped, a capture stays in the outbox and the
badge shows it; when the server returns, it appears once in the Inbox.

---

## Segment 07 — Media storage and upload

### Task 07.1 — media store

**Files:** Create `src/server/waffle/media.ts`; create `tests/waffle-media.test.ts`.

**Interfaces:**
```ts
export function addMedia(ownerType: "entry" | "task", ownerId: string, file: { bytes: Uint8Array; mime: string; filename: string }): MediaRow;
export function listMedia(ownerType: "entry" | "task", ownerId: string): MediaRow[];
export function deleteMedia(id: string): void;
export function mediaFilePath(id: string): string;
```
- [ ] **Step 1: failing tests** — writes under `data/media/<yyyy>/<mm>/<id>.<ext>`; rejects
  >20 MB and non-image/audio mime; deleting removes the file and the row; unknown owner
  throws.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 07.2 — upload/serve routes and attach UI

**Files:** Create `app/api/waffle/media/route.ts`, `app/api/waffle/media/[id]/route.ts`,
`components/waffle/media-strip.tsx`; modify `components/waffle/entry-drawer.tsx`,
`components/waffle/capture-dialog.tsx`; create `tests/waffle-media-route.test.ts`.

- [ ] **Step 1: failing tests** — multipart upload attaches to an entry and returns the row;
  `GET /api/waffle/media/:id` serves the bytes with the stored content type and
  `Cache-Control: private, max-age=31536000, immutable`; upload with a bad mime is 415.
- [ ] **Step 2–4:** fail, implement (browser downscales to ≤2048 px before upload; no sharp),
  pass, gates, commit.

**Segment acceptance:** a photo attached to an entry survives a restart and renders in the
drawer.

---

## Segment 08 — ML worker: embeddings, OCR, speech

### Task 08.1 — the worker process and its client

**Files:** Create `src/server/waffle/ml/worker.ts`, `src/server/waffle/ml/worker-client.ts`,
`src/server/waffle/ml/jobs.ts`; create `tests/waffle-ml-client.test.ts`.

**Interfaces:**
```ts
export type MlOp = "ping" | "embed" | "ocr" | "transcribe";
export function mlCall<T>(op: MlOp, payload: unknown, timeoutMs?: number): Promise<T>;
export function mlStatus(): Promise<{ running: boolean; models: string[]; rssMb: number }>;
export function stopMlWorkerForTest(): void;
export function enqueueMlJob(job: { kind: MlOp; ownerType: OwnerType; ownerId: string; payload?: unknown }): string;
export function runMlQueueOnce(now: Date): Promise<number>;
```
Protocol: newline-delimited JSON over `data/ml.sock`; request `{id, op, payload}`; response
`{id, ok, result|error}`. The worker is stateless; it never opens the DB.
- [ ] **Step 1: failing test** — a fake worker script (a small node file) echoes `ping`; the
  client spawns it, times out on silence, and kills it after `stopMlWorkerForTest`.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 08.2 — embeddings

**Files:** Create `src/server/waffle/embeddings.ts`, `src/server/waffle/ml/embed-worker.ts`;
create `tests/waffle-embeddings.test.ts`.

**Interfaces:**
```ts
export function embedOwner(ownerType: OwnerType, ownerId: string): Promise<void>;
export function searchSemantic(q: string, opts?: { types?: OwnerType[]; limit?: number }): Promise<Array<{ ownerType: OwnerType; ownerId: string; score: number }>>;
export function reindexEmbeddings(): Promise<number>;
```
Storage: `embeddings(owner_type, owner_id, model, dim, vec BLOB, text_hash, updated_at)`;
vectors are Float32; skip re-embedding when `text_hash` is unchanged.
- [ ] **Step 1: failing test** — with a fake embedder returning deterministic vectors,
  `embedOwner` stores 384 floats; `searchSemantic` ranks the nearest first; an unchanged
  hash skips; cosine is computed in a preallocated buffer.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 08.3 — OCR and speech

**Files:** Create `src/server/waffle/ml/ocr-worker.ts`, `src/server/waffle/ml/asr-worker.ts`;
modify `src/server/waffle/media.ts`; create `tests/waffle-ocr.test.ts`.

- [ ] **Step 1: failing tests** — OCR writes `media.ocr_text` and re-indexes the owner's
  `search_index` row (a keyword search then finds the photo); a failed OCR sets
  `ocr_state='failed'` and leaves the row usable; transcription stores `transcript` and a
  duration; an unsupported language degrades to `unavailable`, never a network fetch.
- [ ] **Step 2–4:** fail, implement (tesseract.js with `langPath` at
  `data/models/tessdata`, `TRANSFORMERS_OFFLINE=1` after provisioning), pass, gates, commit.

### Task 08.4 — model provisioning and status routes

**Files:** Create `app/api/waffle/ml/status/route.ts`,
`app/api/waffle/ml/reindex/route.ts`, `src/server/waffle/ml/provision.ts`;
create `components/settings/ml-section.tsx`; create `tests/waffle-ml-status.test.ts`.

- [ ] **Step 1: failing tests** — status reports model presence without downloading; reindex
  enqueues and returns a count; a missing model returns a clear `needsDownload` flag.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

**Segment acceptance:** on this machine, with the real models provisioned, a capture is
embedded in <2 s end-to-end and an image's OCR text is searchable.

---

## Segment 09 — Task engine API

### Task 09.1 — projects, sections, labels, views

**Files:** Create `src/server/waffle/projects.ts`, `labels.ts`, `views.ts`;
create `tests/waffle-projects.test.ts`.

- [ ] **Step 1: failing tests** — a project nests one level (`parent_id`), a section
  belongs to a project, deleting a project with tasks is refused unless `{cascade:true}`,
  labels are unique by name, saved views round-trip their config, pinned order is stable.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 09.2 — tasks CRUD, ordering, bulk

**Files:** Create `src/server/waffle/tasks.ts`; create `tests/waffle-tasks.test.ts`.

**Interfaces:**
```ts
export function createTask(input: CreateTaskInput): Task;
export function updateTask(id: string, patch: TaskPatch): Task;
export function deleteTask(id: string, opts?: { hard?: boolean }): void;
export function moveTask(id: string, to: { projectId?: string | null; sectionId?: string | null; beforeId?: string | null }): Task;
export function bulkApply(ids: string[], patch: TaskPatch): number;
```
- [ ] **Step 1: failing tests** — one-level subtasks enforced; `orderKey` stays ordered
  under 50 inserts; moving between sections rewrites `order_key`; bulk reschedule sets one
  local date for all; completing a parent does not auto-complete children.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 09.3 — completion and recurrence advance

**Files:** Modify `src/server/waffle/tasks.ts`; create `tests/waffle-task-complete.test.ts`.

- [ ] **Step 1: failing tests** — completing a fixed recurring task writes
  `task_completions` and advances `due_at` to the next occurrence, cancelling that
  occurrence's reminders; completing an `every!` task anchors to now; un-completing
  restores the previous occurrence; a non-recurring task just completes; an uncompletable
  task never completes.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 09.4 — reminders CRUD and automatic reminders

**Files:** Create `src/server/waffle/reminders.ts`; create `tests/waffle-reminders.test.ts`.

- [ ] **Step 1: failing tests** — adding a due time creates the default relative reminder
  once (not twice on edit); multiple reminders per task; deleting a task deletes its
  reminders; a reminder recomputes `next_fire_at` on due change and on snooze; location
  reminders require lat/lng/radius.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 09.5 — routes

**Files:** Create `app/api/waffle/tasks/route.ts`, `tasks/[id]/route.ts`,
`tasks/[id]/complete/route.ts`, `tasks/[id]/snooze/route.ts`, `tasks/[id]/move/route.ts`,
`tasks/bulk/route.ts`, `projects/route.ts`, `projects/[id]/route.ts`, `sections/route.ts`,
`labels/route.ts`, `views/route.ts`, `views/[id]/route.ts`, `reminders/route.ts`,
`reminders/[id]/route.ts`; create `tests/waffle-task-routes.test.ts`.

- [ ] **Step 1: failing tests** — each route's happy path + one validation failure + the
  idempotency rule on POST; `waffle-changed` fires once per mutation.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

**Segment acceptance:** the full task lifecycle is drivable with `curl` against a dev
server, and every mutation appears on the event bus.

---

## Segment 10 — Task UI

### Task 10.1 — Today (real), task list, grouping

**Files:** Create `components/waffle/today-view.tsx`, `task-row.tsx`, `task-list.tsx`,
`src/core/waffle/view-model.ts`; modify `app/page.tsx`; create
`tests/waffle-today.test.tsx` and `tests/view-model.test.ts`.

- [ ] **Step 1: failing tests** — the view model groups by day, sorts (priority, time),
  caps NOW at 7 rows; Today renders NOW/NEXT/CAPTURED/RESURFACED headings; an overdue task
  shows a "reschedule" affordance, not a red count.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 10.2 — task drawer, quick add, subtasks, reminders editor

**Files:** Create `components/waffle/task-drawer.tsx`, `quick-add.tsx`, `reminder-editor.tsx`;
modify `components/waffle/capture-dialog.tsx`; create `tests/task-drawer.test.tsx`.

- [ ] **Step 1: failing tests** — the drawer edits every field and saves once; quick add
  shows parsed chips; a subtask adds under the parent; a reminder can be added/removed and
  shows the human text ("30 min before").
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 10.3 — board, saved views, bulk selection, drag and drop

**Files:** Create `components/waffle/board-view.tsx`, `saved-views.tsx`,
`components/waffle/selection.ts`; modify `components/waffle/task-list.tsx`; create
`tests/board-view.test.tsx`, `tests/selection.test.ts`.

- [ ] **Step 1: failing tests** — board columns are sections; dragging between columns
  calls move once; multi-select bulk reschedule/complete; a saved view filters exactly.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 10.4 — keyboard, command palette, honours `Q`/`⌘⇧Space`

**Files:** Create `components/waffle/command-palette.tsx`; modify
`components/keyboard-shortcuts.tsx`, `components/waffle/capture-dialog.tsx`; create
`tests/waffle-keyboard.test.ts`.

- [ ] **Step 1: failing tests** — the registry maps `G T/I/M/A`, `Q`, `Space`, `E`, `?`;
  the palette lists capture/navigate/complete and runs them; no shortcut fires while an
  input is focused (except Escape).
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

**Segment acceptance:** a task can be created, edited, completed, rescheduled and deleted
without a mouse.

---

## Segment 11 — Scheduler, reminders, notification outbox

### Task 11.1 — `next_fire_at` recomputation

**Files:** Create `src/server/waffle/scheduler.ts`; create `tests/waffle-scheduler.test.ts`.

**Interfaces:**
```ts
export function startScheduler(opts?: { intervalMs?: number }): void;
export function stopScheduler(): void;
export function tick(now: Date): number;            // fires due reminders, returns count
export function recomputeReminder(id: string, now?: Date): void;
```
- [ ] **Step 1: failing tests** — with a fake clock, a reminder due now fires exactly once;
  a second tick at the same time fires zero; an edit moves `next_fire_at`; the scheduler is
  a globalThis singleton (two calls to `startScheduler` leave one timer).
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 11.2 — the notification outbox

**Files:** Create `src/server/waffle/notifications.ts`; create
`tests/waffle-notifications.test.ts`.

- [ ] **Step 1: failing tests** — a fired reminder writes one `notifications` row and emits
  `waffle-changed`; `pullNotifications(deviceId, since)` is cursor-ordered and idempotent;
  acking a "complete" action completes the task and cancels sibling reminders; acking
  "snooze 10m" moves the fire time; a task with a due time but no reminder still gets the
  automatic one (integration with 09.4); a reminder with no due time fires as scheduled.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 11.3 — schedule and ack routes

**Files:** Create `app/api/waffle/schedule/route.ts`, `app/api/waffle/ack/route.ts`,
`app/api/waffle/notifications/route.ts`; create `tests/waffle-schedule-route.test.ts`.

- [ ] **Step 1: failing tests** — `/schedule?from&to&device` returns expanded occurrences
  with stable ids (task + occurrence), sorted; `/ack` applies complete/snooze idempotently;
  `/notifications?since` returns the device's rows only.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 11.4 — quiet hours

**Files:** Modify `src/server/waffle/scheduler.ts`; create `tests/waffle-quiet-hours.test.ts`.

- [ ] **Step 1: failing tests** — a P2 reminder at 02:00 is deferred to 07:00; a P1
  reminder fires at 02:00; the deferred fire is not duplicated when the window opens.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

**Segment acceptance:** with a 1-minute clock and a real reminder, the row appears in
`notifications` once and the SSE event fires.

---

## Segment 12 — Google Calendar

### Task 12.1 — service-account auth and the calendar

**Files:** Create `src/server/waffle/gcal/auth.ts`, `gcal/client.ts`; create
`tests/gcal-auth.test.ts`.

**Interfaces:**
```ts
export interface GcalState { status: "disconnected" | "connected" | "error"; calendarId: string | null; error: string | null }
export function connectServiceAccount(keyPath: string): Promise<GcalState>;
export function gcalState(): GcalState;
export function disconnectGcal(): void;
```
- [ ] **Step 1: failing tests** — a malformed key file gives `error` with a message and no
  throw to the caller; a valid stub key + a loopback stub API creates/reuses the calendar
  and persists `calendar_id`; disconnecting clears the token but keeps events.
- [ ] **Step 2–4:** fail, implement (JWT sign with `jose`, already a dependency; refresh
  via `oauth2/v4/token`), pass, gates, commit.

### Task 12.2 — event mapping

**Files:** Create `src/server/waffle/gcal/mapping.ts`; create `tests/gcal-mapping.test.ts`.

- [ ] **Step 1: failing tests** — a timed task maps to a timed event with the project
  colour and `extendedProperties.private.waffleTaskId`; an all-day task maps to an all-day
  event; a recurring task maps to **one** event with an RRULE; relative reminders map to
  `reminders.overrides` (max 5, absolute ones dropped); a class block maps to a weekly
  event bounded by the term; an assessment maps to an all-day `⚠` event.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 12.3 — push and pull

**Files:** Create `src/server/waffle/gcal/sync.ts`; create `tests/gcal-sync.test.ts`.

**Interfaces:**
```ts
export function enqueueGcalWrite(taskId: string): void;
export async function pollGcal(now?: Date): Promise<{ applied: number; conflicts: number }>;
export async function syncGcalNow(now?: Date): Promise<void>;
```
- [ ] **Step 1: failing tests** against a loopback stub — a create is a `POST`; a patch is a
  `PATCH` with the stored etag; a deleted event clears `due_at` and logs a conflict-free
  `activity` row; a moved event updates `due_at`; both sides changed → newer timestamp wins
  and a `conflict` activity row is written; a `410` triggers a full resync.
- [ ] **Step 2–4:** fail, implement (syncToken, `singleEvents=false`, `showDeleted=true`
  pagination), pass, gates, commit.

### Task 12.4 — completion, deletion, offline tolerance

**Files:** Modify `src/server/waffle/gcal/sync.ts`; create
`tests/gcal-completion.test.ts`.

- [ ] **Step 1: failing tests** — completing a one-off task deletes its event; completing
  one instance of a recurring task deletes that instance (EXDATE) and leaves the series; a
  task deleted while offline is deleted on the next successful push; an event deleted while
  the app was offline does not resurrect the old due date.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 12.5 — routes and settings UI

**Files:** Create `app/api/waffle/calendar/status/route.ts`, `connect/route.ts`,
`sync/route.ts`; create `components/settings/calendar-section.tsx`; create
`tests/gcal-routes.test.ts`.

- [ ] **Step 1: failing tests** — status reports the four states; connect validates the
  key path (never returns key material); sync returns counts; the mirror toggle writes
  `settings.waffle.mirrorRemindersToGcal`.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

**Segment acceptance:** against a real service account (owner-provided), a task appears in
Google Calendar, a hand-moved event updates the task, and completing the task removes it.

---

## Segment 13 — Academic domain and API

### Task 13.1 — terms, courses, class blocks

**Files:** Create `src/server/waffle/academic.ts`, `src/core/waffle/grade.ts`;
create `tests/waffle-academic.test.ts`.

- [ ] **Step 1: failing tests** — a course belongs to a term; a class block validates
  weekday 1–7 and start < end; blocks expand into Google events (mapping tested in 12.2);
  archiving a course hides it from lists but keeps its tasks.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 13.2 — assessments, linkage, grade

**Files:** Modify `src/server/waffle/academic.ts`; create
`tests/waffle-academic-link.test.ts`, `tests/waffle-grade.test.ts`.

- [ ] **Step 1: failing tests** — creating an assessment with a date creates one task; the
  date is written to both in one transaction; editing either date updates the other;
  completing the task marks the assessment `submitted`; un-completing returns `open`;
  deleting the assessment deletes its task; deleting the task leaves the assessment open;
  `Today` never returns both; `computeGrade` matches a hand-computed weighted average and
  handles ungraded assessments.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 13.3 — readings and lectures

**Files:** Modify `src/server/waffle/academic.ts`; create `tests/waffle-readings.test.ts`.

- [ ] **Step 1: failing tests** — a reading's status transitions; a reading links to an
  entry without copying text; a lecture links to a chat session and a source id; deleting a
  linked entry nulls the reference, never the lecture.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 13.4 — routes

**Files:** Create `app/api/waffle/academic/*` (terms, courses, blocks, assessments,
readings, lectures, `grade/[courseId]`); create `tests/waffle-academic-routes.test.ts`.

- [ ] **Step 1: failing tests** — happy path + validation + idempotent POST for each;
  grade returns the computed shape; `waffle-changed` fires.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

---

## Segment 14 — Academic UI

### Task 14.1 — courses list and course page

**Files:** Create `app/academic/page.tsx`, `app/academic/[courseId]/page.tsx`,
`components/waffle/academic/course-list.tsx`, `course-page.tsx`; create
`tests/academic-ui.test.tsx`.

- [ ] **Step 1: failing tests** — the list shows code, title, term, next deadline; the
  course page renders tabs (Assignments, Readings, Schedule, Lectures, Grade) and the grade
  card's arithmetic.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 14.2 — assessments table, timetable grid, grade helper

**Files:** Create `components/waffle/academic/assessments-table.tsx`, `timetable.tsx`,
`grade-card.tsx`; create `tests/academic-tables.test.tsx`.

- [ ] **Step 1: failing tests** — the table sorts by due and shows weight/score/status; the
  timetable renders a 7 × 12 grid with blocks positioned by minutes; the grade card shows
  current, graded weight, and "what you need on the rest".
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

**Segment acceptance:** a term with two courses, three assessments and a timetable renders
correctly at 390 px and 1280 px.

---

## Segment 15 — Search

### Task 15.1 — keyword search and operators

**Files:** Create `src/server/waffle/search.ts`, `src/core/waffle/query.ts`; create
`tests/waffle-search.test.ts`.

**Interfaces:**
```ts
export function parseQuery(q: string): { text: string; filters: { kind?: string; tag?: string; project?: string; dueBefore?: string; dueAfter?: string } };
export function searchAll(q: string, mode: "keyword" | "meaning" | "merged", opts?: { limit?: number }): Promise<SearchResults>;
```
- [ ] **Step 1: failing tests** — operator parsing; keyword finds an OCR word; filters
  narrow; a 2-character query falls back to `LIKE`; ranking puts a title hit first.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 15.2 — merged ranking and API

**Files:** Modify `src/server/waffle/search.ts`, create `src/core/waffle/fusion.ts`,
`app/api/waffle/search/route.ts`; create `tests/waffle-search-merge.test.ts`.

- [ ] **Step 1: failing tests** — RRF merges two ranked lists deterministically; a missing
  embedding model degrades to keyword only (no error); the route returns grouped results
  (tasks, entries, academic) with stable ids.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 15.3 — search UI

**Files:** Create `components/waffle/search-bar.tsx`, `search-results.tsx`; modify
`components/waffle/command-palette.tsx`; create `tests/search-ui.test.ts`.

- [ ] **Step 1: failing tests** — the bar debounces 150 ms; the mode toggle switches; results
  group by type; selecting a result opens the right drawer; empty state is honest.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

**Segment acceptance:** typing a Bangla word finds the transcribed voice note; describing a
memory finds it by meaning.

---

## Segment 16 — Insights and resurfacing

### Task 16.1 — weekly stats

**Files:** Create `src/server/waffle/insights.ts`, `app/api/waffle/insights/route.ts`;
create `tests/waffle-insights.test.ts`.

- [ ] **Step 1: failing tests** — counts over a seeded week (completed, captured, added,
  overdue trend, per-course load); an empty week returns zeros, not nulls; no score.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 16.2 — resurfacing card

**Files:** Create `src/core/waffle/resurface.ts`; modify
`components/waffle/today-view.tsx`; create `tests/waffle-resurface.test.ts`.

- [ ] **Step 1: failing tests** — selection is deterministic for a given clock (same three
  entries); it prefers entries older than 30 days with keyword overlap to this week's tasks;
  it hides entries already resurfaced in the last 14 days; it renders three rows and a
  dismiss that survives a reload.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 16.3 — the card UI and settings toggle

**Files:** Create `components/waffle/insights-card.tsx`,
`components/settings/waffle-section.tsx`; create `tests/insights-card.test.tsx`.

- [ ] **Step 1: failing tests** — the card collapses, shows four numbers, and never red.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

**Segment acceptance:** a week of real use produces a believable card.

---

## Segment 17 — Host deployment and cutover

### Task 17.1 — runtime + install scripts

**Files:** Create `scripts/host/install.mjs`, `scripts/host/upgrade.mjs`,
`scripts/host/backup.mjs`, `scripts/host/waffle-host.env.example`,
`scripts/host/waffle-host.service`, `scripts/host/waffle-ml.service`;
create `tests/host-scripts.test.ts`.

- [ ] **Step 1: failing tests** — `install --dry-run` prints the plan and touches nothing;
  the unit files contain `AllowedCPUs`, `MemoryMax`, `Restart=always`, `Linger` guidance;
  `upgrade --dry-run` lists the steps; `backup` calls `runBackup` with `WAFFLE_BACKUP_DIR`.
- [ ] **Step 2–4:** fail, implement, pass, gates, commit.

### Task 17.2 — deploy to the host and verify

**Files:** Modify `docs/waffle.md` (#17), `mobile/README.md` (pairing), `README.md`
(host mode). Create `docs/host-setup.md`.

- [ ] **Step 1:** confirm with the owner before running anything on the host. Then:
  `ssh waffle@100.124.202.57`, install the Node 26 runtime under `~/.local/share/waffle`,
  copy the built server, enable `waffle-host` + `waffle-ml` (`systemctl --user`,
  `loginctl enable-linger`), set `LH_DATA_DIR`, start.
- [ ] **Step 2:** verify from this machine: `curl` the listener with a pairing token, pair,
  fetch `/api/waffle/entries`, post one capture, confirm the ERP is untouched
  (`free -m`, `docker stats --no-stream`, `cat /proc/loadavg`).
- [ ] **Step 3:** record the numbers in the progress report and commit the docs.

**Segment acceptance:** the host serves the app to the laptop and the tablet over Tailscale;
the ERP's memory and load are unchanged within noise.

---

## Segment 18 — Android notifications

### Task 18.1 — Capacitor plugins and Android config

**Files:** Modify `mobile/package.json`, `mobile/android/app/build.gradle`,
`mobile/android/app/src/main/AndroidManifest.xml`, `mobile/android/app/src/main/java/com/waffle/learnharness/MainActivity.java`;
create `mobile/android/app/src/main/java/com/waffle/learnharness/Alarms.java`.

- [ ] **Step 1:** add `@capacitor/local-notifications@7.0.7`, `@capacitor/app@7.x`,
  `@capacitor/preferences@7.x`, `@capacitor/network@7.x`; permissions
  `SCHEDULE_EXACT_ALARM`, `RECEIVE_BOOT_COMPLETED`, `POST_NOTIFICATIONS`, `VIBRATE`;
  boot receiver; notification channels in `Alarms.createChannels()`.
- [ ] **Step 2:** `npx cap sync android`; build; the build is the test.
- [ ] **Step 3:** commit.

### Task 18.2 — schedule pull, local alarms, actions, ack

**Files:** Create `mobile/www/app/notifications.js`, `mobile/www/app/api.js`; modify
`mobile/www/index.html`; create `tests/mobile-schedule.test.mjs`.

- [ ] **Step 1: failing tests** — the pure mapping (occurrence → `LocalNotifications.schedule`
  payload) yields one alarm per occurrence, stable ids (hash of task+time), `allowWhileIdle`,
  and action buttons Complete/Snooze 10m/1h/Tomorrow; a schedule fetch replaces the local
  set without duplicating; an ack while offline queues.
- [ ] **Step 2–4:** fail, implement, pass, build the APK, commit.

### Task 18.3 — exact-alarm permission flow and boot re-arm

**Files:** Modify `Alarms.java`, `MainActivity.java`; create
`mobile/www/app/permissions.js`; create `tests/mobile-permissions.test.mjs`.

- [ ] **Step 1: failing tests** — the pure state machine: unknown → denied → granted →
  inexact fallback; the UI copy for each; boot re-arms from `Preferences`.
- [ ] **Step 2–4:** fail, implement, build, commit.

**Segment acceptance:** a reminder rings on the X200 Pro with the host powered off (owner
installs the APK and confirms; record the result in the progress report).

---

## Segment 19 — Android offline capture, share, voice

### Task 19.1 — offline capture sheet in the launcher

**Files:** Modify `mobile/www/index.html`, create `mobile/www/app/outbox.js`; create
`tests/mobile-outbox.test.mjs`.

- [ ] **Step 1: failing tests** — the launcher renders a capture sheet without the host;
  saves to `Preferences` + IndexedDB; the queued count shows; a drain posts in order with
  idempotency keys and clears only on success.
- [ ] **Step 2–4:** fail, implement, pass, commit.

### Task 19.2 — share target, camera, native voice

**Files:** Modify `AndroidManifest.xml` (SEND intent filter), `MainActivity.java`;
create `mobile/android/app/src/main/java/com/waffle/learnharness/AudioCapture.java`;
create `mobile/www/app/voice.js`; create `tests/mobile-voice.test.mjs`.

- [ ] **Step 1: failing tests** — the WAV header writer produces a valid 16 kHz mono file
  for a known sample; the share intent hands text to the capture sheet; the voice flow
  uploads and attaches.
- [ ] **Step 2–4:** fail, implement, build, commit.

**Segment acceptance:** share a link from Chrome into Waffle and it lands in the Inbox; a
spoken Bangla note becomes searchable text.

---

## Segment 20 — Android widget, tile, geofence

### Task 20.1 — Glance widget and Quick Settings tile

**Files:** Create `mobile/android/app/src/main/java/com/waffle/learnharness/widget/TaskWidget.kt`,
`widget/WidgetReceiver.kt`, `tile/CaptureTileService.kt`; add Glance dependencies; modify
`AndroidManifest.xml`; create `mobile/android/app/src/main/res/xml/task_widget_info.xml`.

- [ ] **Step 1:** the widget renders today's tasks from `Preferences` and a "capture" row
  that opens the sheet; resizing works; the tile opens the capture sheet.
- [ ] **Step 2:** build; install; owner confirms on the phone.
- [ ] **Step 3:** commit.

### Task 20.2 — geofences

**Files:** Create `mobile/android/app/src/main/java/com/waffle/learnharness/Geofences.java`;
modify `Alarms.java`, `MainActivity.java`; create `tests/mobile-geofence.test.mjs`.

- [ ] **Step 1: failing tests** — the pure mapping (reminder → geofence request) caps at 20,
  uses 150 m default, and drops reminders without coordinates.
- [ ] **Step 2–4:** fail, implement, build, commit.

**Segment acceptance:** the widget shows today's tasks; a location reminder fires on arrival
(or the owner records that OriginOS blocked it — honestly).

---

## Segment 21 — Hardening, docs, artifacts

### Task 21.1 — backup/restore drill

- [ ] Run `backup` on the host, restore into a clean directory, boot, verify the entry
  count, a media file and an embedding search; record times in the progress report.
- [ ] Fix whatever the drill exposes; commit.

### Task 21.2 — docs and deviations

- [ ] `docs/waffle.md` rows #16–#N for every deviation actually taken (doors, SQLite,
  local models, Google, notifications, AppImage role).
- [ ] Update `README.md`, `docs/architecture.md` (one section), `HANDOFF.md` (rewrite the
  "current state" and "open threads" sections), `mobile/README.md`.
- [ ] Commit.

### Task 21.3 — final artifacts

- [ ] Rebuild the AppImage (`rm -rf dist .next/standalone && next build && build-server &&
  smoke && electron-builder`), rebuild the APK, verify both install/boot.
- [ ] Record sizes and dates in the progress report.
- [ ] Commit.

---

## Self-review notes (for the executor, not a task)

- Every design feature maps to a segment: capture (03/05/06), memory (05/06/07/08/15/16),
  tasks (04/09/10), reminders (11), Google (12), academic (13/14), phone (18/19/20),
  host (17), hardening (21).
- Type consistency: `OwnerType` is used by search, embeddings and media; `ParsedCapture` is
  returned by the parser and stored by capture; `nextFire` is the only place reminder time
  is computed.
- If a task's interfaces disagree with an earlier segment's signature, the earlier segment
  wins — change the plan text and record it in the progress report; do not change shipped
  code to match a later guess.
