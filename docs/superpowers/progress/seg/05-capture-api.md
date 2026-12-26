# Segment 05 — Capture API

status: done
commits: 1e5ac00, f715a9e, 5dfc9ba, 51350a9
gates: tsc=0 eslint=0 tests=42/42
evidence: node node_modules/tsx/dist/cli.mjs --test tests/waffle-entries.test.ts tests/waffle-capture-api.test.ts tests/waffle-entries-route.test.ts -> 42/42; tsc --noEmit -> 0; eslint . -> 0; curl against `next dev` with a temp LH_DATA_DIR: duplicate POST one key -> identical 200 body and one row, no key -> 400, different payload -> 409, GET/PATCH/DELETE/`?soft=0` all as specified, SSE listener saw `event: waffle-changed` / `data: {}`

## Tasks

- [x] 05.1 Entries store + idempotency
- [x] 05.2 Linked task creation
- [x] 05.3 Routes + search index + `waffle-changed`

## Notes

**Contracts other segments consume (names are final):**
`src/server/waffle/entries.ts` — `createEntry({text, chip?, source?, idempotencyKey, deviceId?, now?})`
→ `{entry, task, parsed}`, `listEntries({cursor?, limit?, kind?, collectionId?, includeArchived?})`
→ `{entries, next}`, `getEntry(id)`, `updateEntry(id, patch)`, `deleteEntry(id, {hard?})`,
`WAFFLE_TIME_ZONE = "Asia/Kuala_Lumpur"`, and the error classes `WaffleValidationError`
(`status = 400`), `WaffleNotFoundError` (`404`).
`src/server/waffle/idempotency.ts` — `applyIdempotent<T>(key, deviceId, fn, requestHash?)`,
`requestFingerprint(payload)`, `IdempotencyConflictError` (`409`).
`src/server/waffle/search-index.ts` — `indexRow`, `removeRow`, `rebuildSearchIndex`,
`searchKeyword` exactly as the brief's interface block, plus `IndexRowInput`/`SearchKeywordOptions`.

**Routes (also for report §8 — the roll-up is merge-owned, so it is recorded here):**
- `POST /api/waffle/entries` — `Idempotency-Key` required (400 without); body
  `{text, chip?, source?}`; returns 200 `{entry, task, parsed}`. Device scope from the
  listener's `x-lh-device-id` header. 409 when a key is replayed with a different payload.
- `GET /api/waffle/entries?cursor&limit&kind&collectionId&includeArchived` — lists,
  newest first (`created_at DESC, id DESC`), cursor is the opaque pair. Lists INCLUDE
  archived rows unless `includeArchived=0`.
- `GET/PATCH/DELETE /api/waffle/entries/[id]` — `GET` returns an archived row with
  `archivedAt` set; `PATCH` fields are `title|body|why|collectionId`; `DELETE` is soft by
  default, `?soft=0` is the hard undo. All 404 on an unknown id.
- Event: `waffle-changed` (payload-free) added to `ServerEvents` and
  `SERVER_EVENT_TYPES` in `src/core/events.ts`; it fires ONCE per successful mutation
  (entry + task = one event) and never for an idempotent replay.

**Decisions the brief/design left open (all table-pinned, no design departure):**
1. Idempotency keys are scoped per device by storing the composite
   `${deviceId ?? ""}\u0000${key}` in `client_ops.idempotency_key` (the column is the PK,
   so a shared key on two devices must not collide). `client_ops.result` stores the JSON
   envelope `{hash, result}`.
2. The 409-on-different-payload check needs the request fingerprint, so `applyIdempotent`
   takes an ADDITIVE optional fourth argument `requestHash`. The brief's three-argument
   signature is unchanged and still valid for callers that do not fingerprint.
3. `listEntries` accepts an ADDITIVE optional `includeArchived` so the route can honour
   `?includeArchived=0`; the brief's query fields are unchanged.
4. `entries.body` stays `""` on capture: the typed words survive as the stripped title
   plus the structured task fields (date/time/recurrence/priority), which is the design's
   "one box, two rows" object. `entries.meta` is `{parsed, deviceId}` — parser snapshot
   for token highlighting + source device, nothing load-bearing.
5. Undo removes both rows: hard delete removes the entry, its linked task, its
   `task_tags`, and both `search_index`/`search_fts` rows. Soft delete archives BOTH the
   entry and its linked task (design §8.1 step 7: "afterwards it is an archive"; an
   archived entry must not leave a live task in Today). One `activity` row per mutation.
6. Task defaults from the parser: `due_timezone = Asia/Kuala_Lumpur` only when
   `due_has_time`; `recurrence_dtstart = dueAt` when a rule exists; `priority` from the
   parser (4 default); `order_key` from `orderKey(null, null)`; no reminders (segment 09/11
   own them — `reminderOffsetMin` stays in `parsed` only).
7. `searchKeyword` returns raw `bm25(search_fts, 4.0, 1.0, 2.0)` — LOWER IS BETTER
   (SQLite convention); segment 15 owns negation/recency/fusion. Queries are NFC-normalised
   and reduced to word terms (no FTS syntax injection). `rebuildSearchIndex` re-derives all
   six source types (entries, tasks, courses, assessments, readings, lectures) and returns
   the row count.
8. Entry search text: title + body + why in the indexed text, and
   `extra = kind + collection name + tag names` (design §7.3). `extra` is a plain string so
   segment 07/08 can append OCR/transcript text later without a shape change.

**Ownership-matrix gap (conductor-approved, merge=union configured):**
The matrix names no owner for `src/server/index.ts` or `src/core/index.ts`, but the eslint
import law lets `app/**` import ONLY the two barrels. Segment 05 appended THREE lines at
EOF of `src/server/index.ts` (`export * from "./waffle/entries.ts"`, `.../idempotency.ts`,
`.../search-index.ts`); existing lines were not reordered or edited. `src/core/index.ts`
was NOT touched: the routes take the chip type via `CreateEntryInput["chip"]` from the
server barrel, so no waffle core type crosses `@/src/core` yet. The conductor set
`merge=union` on both barrels for the wave merge; later segments append their own
`export * from "./waffle/<file>.ts";` line and never edit existing ones.

**Carry into report §8:** route list above; event name `waffle-changed`.

**Left as found:** segment 03's open question (a project-only capture such as
"buy milk #shopping" creates no task because `hasTemporal` ignores project tokens) is
unchanged — 05.2 consumes `buildCapture().actionable` exactly as segment 03 defines it.

## Blocked
(nothing)

## Deviations
(none)
