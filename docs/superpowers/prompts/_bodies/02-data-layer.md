---
# SEGMENT 02 — Data layer: config, database, migrations, backup, settings

**Prompt id:** `02-data-layer` · **Depends on:** 01 · **Unblocks:** 03–16
**Estimated work:** ~90k tokens · **Plan:** "Segment 02"

## Why

Every later segment writes to one SQLite database. This segment creates the only place that
knows how to open it, migrate it, back it up, and read its settings. Get the shape right and
the rest of the project is mechanical.

## Your tasks

### 02.1 — paths, `db.ts`, migration runner

**Create:** `src/server/waffle/db.ts`, `src/server/waffle/migrations.ts`,
`tests/waffle-db.test.ts`.
**Modify:** `config.ts`.

Add to `config.ts` (inside `PATHS.data`): `waffleDb`, `waffleMedia`, `waffleBackups`,
`waffleModels`. Export them through `PATHS` exactly like the existing paths.

`db.ts` exports:

```ts
export function waffleDb(): DatabaseSync;
export function migrate(db: DatabaseSync): void;
export function withTx<T>(db: DatabaseSync, fn: () => T): T;
export function resetWaffleDbForTest(): void;
```

Behaviour:
- singleton on `globalThis` (Next compiles routes as separate module entries — module-level
  state forks; this is the same law as `src/core/events.ts` and `src/server/turn-liveness.ts`).
- open with `new DatabaseSync(WAFFLE_DB_FILE)` — **no** `allowExtension`, we do not load
  any native extension.
- pragmas on open: `journal_mode=WAL`, `synchronous=NORMAL`, `busy_timeout=5000`,
  `foreign_keys=ON`, `mmap_size=67108864`.
- create `data/media/`, `data/backups/`, `data/models/` if missing.
- `migrate` is forward-only and transactional: read `PRAGMA user_version` (or a
  `schema_migrations` table — pick one and document it), apply each entry in
  `MIGRATIONS` whose version is greater, record it, set the new version, commit. If the
  stored version is **greater** than `SCHEMA_VERSION`, throw
  `new Error("waffle schema is newer than this build")` and leave the file untouched.
- `resetWaffleDbForTest()` closes and clears the singleton (tests need a fresh file per
  test file; `LH_DATA_DIR` is set before the first import, so the path is fixed per
  process).

`migrations.ts`: `SCHEMA_VERSION`, and `MIGRATIONS: readonly { version: number; sql: string }[]`.
**SQL lives in TypeScript template strings, not `.sql` files** — the Next standalone build
would not carry loose files reliably, and the repo's runtime is bundled.

### 02.2 — schema v1

Implement design §7.2 **verbatim**: `entries`, `collections`, `media`, `entry_links`, `tags`,
`entry_tags`, `search_index`, `search_fts`, `projects`, `sections`, `tasks`, `reminders`,
`task_completions`, `task_tags`, `activity`, `saved_views`, `terms`, `courses`,
`class_blocks`, `assessments`, `readings`, `lectures`, `embeddings`, `ml_jobs`,
`model_state`, `gcal_state`, `gcal_events`, `notifications`, `client_ops`, `sync_state`.

Also the indexes listed right after the schema, including the partial
`CREATE INDEX ... ON reminders(next_fire_at) WHERE enabled = 1`.

`search_fts` is external-content over `search_index`:
`content='search_index', content_rowid='rowid', tokenize="unicode61 remove_diacritics 0", prefix='2 3'`.

### 02.3 — backup and prune

**Create:** `src/server/waffle/backup.ts`, `tests/waffle-backup.test.ts`.

```ts
export interface BackupResult { dir: string; dbBytes: number; files: string[] }
export function runBackup(opts: { now: Date; dataDir: string; backupDir?: string }): BackupResult;
export function pruneBackups(backupDir: string, now: Date, daily?: number, monthly?: number): string[];
```

- DB: `VACUUM INTO '<path>'`. `VACUUM INTO` does not take a bound parameter reliably —
  build the statement with a single-quote-escaped absolute path, and delete an existing
  target first (VACUUM INTO refuses to overwrite).
- JSON stores: `graph/`, `chats/`, `settings.json`, `remote-access.json` — copy text files
  line-validated: split on `\n`, keep only lines that `JSON.parse` cleanly when the file is
  `.jsonl`, and drop/report a trailing partial line. Never "repair" a line silently.
- Media: hardlink mirror (`fs.linkSync`) under `media/`, falling back to copy across
  devices (EXDEV).
- **Exclude** `auth.json` and `models/` explicitly, and assert their absence in the test.
- Retention: 14 daily + 6 monthly, deterministic given `now`.

### 02.4 — the `waffle` settings block

Implement design §7.5 in `src/core/settings.ts`, following the file's existing pattern (a
`WaffleSettings` interface, a factory entry in `FACTORY_SETTINGS`, a `sanitizeWaffle()`
called from the resolver). Clamp as the design says. Preserve unknown keys. An old record
without `waffle` must resolve to the factory.

**Create every key now, including the ones later segments use** — this file is owned by this
segment only, so nobody else may edit it: `smartDates`, `defaultCaptureKind`,
`defaultReminderOffsetMin`, `snoozeDefaultMin`, `quietHours`, `mirrorRemindersToGcal`,
`calendarId`, `gcalOwnerEmail`, `ml` (`embedModel`, `whisperModel`, `budget`), `cloudAssist`
(`enabled`, `dailyTokenBudget`), `resurfaceCard`. Clamp/validate each; unknown keys survive.
Later segments read these keys; if one is missing they must not add it — they report it.

## Pitfalls

- Tests that import `config.ts` bind `PATHS` at import time. Set `LH_DATA_DIR` **first**.
- `DatabaseSync` is synchronous; do not wrap it in promises.
- `withTx` must roll back on throw and rethrow; do not swallow errors.
- Do not put SQL in routes or components. This segment owns all of it so far.
- Node 26 prints an experimental warning for `node:sqlite` on some versions; it is harmless
  — do not suppress stderr in tests.
- The migration must be runnable twice in a row (idempotent) and must not lose data.

## Acceptance

- `tests/waffle-db.test.ts`, `tests/waffle-schema.test.ts`, `tests/waffle-backup.test.ts`,
  `tests/settings-waffle.test.ts` pass.
- A backup taken from a seeded temp dir opens with `PRAGMA integrity_check` = `ok`, and the
  truncated JSONL line is absent.
- Full gates green.

Record the new file map rows in the progress report §9.
