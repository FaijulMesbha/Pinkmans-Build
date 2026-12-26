# Segment 02 — Data layer

status: done
commits: 40fb702, 9ba0bbb, 1f78ffe, 329b51d
gates: tsc=0 eslint=0 tests=92/92 (waffle-db+waffle-schema+waffle-backup+settings-waffle)
evidence: node node_modules/tsx/dist/cli.mjs --test tests/waffle-db.test.ts tests/waffle-schema.test.ts tests/waffle-backup.test.ts tests/settings-waffle.test.ts — 92/92; tsc --noEmit 0; eslint . 0

## Tasks

- [x] 02.1 Config paths, `db.ts`, migration runner
- [x] 02.2 Schema v1 (+ `search_index`/`search_fts`)
- [x] 02.3 Backup + prune
- [x] 02.4 `waffle` settings block — ALL keys at once (ml, cloudAssist, calendarId, gcalOwnerEmail, resurfaceCard)

## Notes
- **Downstream entry point:** `resolveWaffle(record)` is the downstream entry point and is deliberately
  not on EffectiveSettings. `src/core/settings-resolution.ts` was not modified. `settings.ts` is
  re-exported by the `src/core/index.ts` barrel, so `@/src/core` already exposes
  `resolveWaffle`/`WaffleSettings`/`FACTORY_SETTINGS.waffle`.
- Settings shape: every key of design §7.5 plus `gcalOwnerEmail` (`string | null`, factory
  `null`) and `resurfaceCard` (`boolean`, factory `true`) named by this segment's brief.
  `ml.budget` is a non-empty preset name (factory `"light"`); the design pins no enum, so
  the sanitizer does not invent one. Clamps: reminder offset 0–1440, snooze 1–1440,
  quiet-hour clocks normalised to `HH:MM` (invalid drops to the factory), daily token
  budget 0–1 000 000. Unknown keys survive at every level (waffle, quietHours, ml,
  cloudAssist); an invalid known key is never resurrected by the top-level unknown-key loop.
  An old record with no `waffle` resolves exactly to `FACTORY_SETTINGS.waffle`.
- Backup (02.3): snapshots are `<backupDir>/YYYY-MM-DD` using the local
  `Asia/Kuala_Lumpur` day (the 03:00 job must be dated that morning, not the previous UTC
  day). `pruneBackups` keeps the newest 14 date-named dirs plus the newest dir of each of
  the newest 6 calendar months (deduplicated: 20 dirs max, 19 when the newest month's latest
  is already among the daily 14). Future-dated dirs and non-`YYYY-MM-DD` entries are left
  alone. JSONL lines that fail `JSON.parse` are dropped and reported on stderr — never
  repaired. `BackupResult.files` is relative POSIX paths, DB first. `runBackup` throws
  `waffle database not found: <path>` when `<dataDir>/waffle.db` is absent.
- Progress report §9: the umbrella row `src/server/waffle/* | SQL + IO + integrations | 02,
  05, 07–13, 15` already covers this segment's files; `waffle-core-progress.md` is
  merge-owned and was not edited (executor brief line 112).
- Test counts: waffle-db+`waffle-schema` were 60/60 at resume; backup adds 10 and
  settings-waffle 22, total 92/92.

## Blocked
(nothing)

## Deviations
(none)
