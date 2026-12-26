---
# SEGMENT 05 — Capture and log API

**Prompt id:** `05-capture-api` · **Depends on:** 02, 03 · **Unblocks:** 06, 15
**Estimated work:** ~90k tokens · **Plan:** "Segment 05"

## Why

The capture endpoint is the only write that must never fail or duplicate. It creates the
entry, the linked task when the text is actionable, the search row, and the event — in one
transaction.

## Your tasks

### 05.1 — entries store and idempotency

**Create:** `src/server/waffle/entries.ts`, `src/server/waffle/idempotency.ts`,
`tests/waffle-entries.test.ts`.

```ts
export function createEntry(input: { text: string; chip?: EntryKind | null; source?: string;
  idempotencyKey: string; deviceId?: string; now?: Date }): { entry: Entry; task: Task | null; parsed: ParsedCapture };
export function listEntries(q: { cursor?: string; limit?: number; kind?: EntryKind; collectionId?: string }): { entries: Entry[]; next: string | null };
export function getEntry(id: string): Entry | null;
export function updateEntry(id: string, patch: Partial<Pick<Entry, "title"|"body"|"why"|"collectionId">>): Entry;
export function deleteEntry(id: string, opts?: { hard?: boolean }): void;
export function applyIdempotent<T>(key: string, deviceId: string | null, fn: () => T): T;
```

- `applyIdempotent` reads `client_ops`; if the key exists, returns the stored JSON result.
  Otherwise runs `fn`, stores the result, and returns it. Keys are scoped per device.
- One transaction per write: the entry row, the `activity` row, the result, and (in 05.2)
  the task — all or nothing.
- Cursor pagination: `created_at DESC, id DESC`, cursor encodes both; never offset-based.
- Soft delete sets `archived_at`; hard delete removes the row and its `search_index` row.

### 05.2 — capture creates the linked task

`createEntry` calls `parseCapture` (segment 03) with the resolved settings
(`smartDates`, timezone) and the project/label lists, then `classify`/`buildCapture`.
When `actionable`:

- insert the `tasks` row with `entry_id`, `due_at`, `due_has_time`, `recurrence_rule`,
  `recurrence_mode`, `recurrence_dtstart`, `priority`, `project_id`, `title`, `order_key`,
  `created_at`/`updated_at`;
- insert `task_tags` rows;
- **do not** insert reminders here — segment 09 owns automatic reminders. Leave
  `reminderOffsetMin` in `parsed` only.

Test: "call the dentist tomorrow 5pm" → one entry (`kind: "capture"`), one task
(`dueAt` 17:00 local = 09:00 UTC, `entryId` set, priority 4, no project); a preference
entry creates no task; undo deletes both; a Bangla-only title round-trips byte-identically.

### 05.3 — routes, search index, event

**Create:** `app/api/waffle/entries/route.ts`, `app/api/waffle/entries/[id]/route.ts`,
`src/server/waffle/search-index.ts`; **modify** `src/core/events.ts`.

```ts
// search-index.ts
export function indexRow(r: { ownerType: OwnerType; ownerId: string; title: string; body: string; extra: string }): void;
export function removeRow(ownerType: OwnerType, ownerId: string): void;
export function rebuildSearchIndex(): number;
export function searchKeyword(q: string, opts?: { types?: OwnerType[]; limit?: number }): Array<{ ownerType: OwnerType; ownerId: string; score: number }>;
```

Event: add `"waffle-changed": Record<string, never>` to `ServerEvents` and to
`SERVER_EVENT_TYPES`. It is one new fact; clients refetch. Do not add a payload.

Routes:
- `POST /api/waffle/entries` — requires `Idempotency-Key` (400 without). Body
  `{ text, chip?, source? }`. Returns `{ entry, task, parsed }`.
- `GET /api/waffle/entries?cursor&limit&kind` — list.
- `GET/PATCH/DELETE /api/waffle/entries/[id]` — `DELETE` soft by default, `?soft=0` hard.
- Every handler is thin: parse the request, call one server function, return JSON.

Search text for an entry: title + body + why + tag names + collection name. `extra` holds
kind and collection. OCR text and transcripts arrive in segment 07/08 — leave `extra`
mergeable.

## Pitfalls

- Hermetic tests: `process.env.LH_DATA_DIR = fs.mkdtempSync(...)` **before** importing the
  route or the store.
- The idempotency key must be stored **inside** the same transaction as the rows.
- `waffle-changed` fires once per successful mutation — not per row (entry + task = one
  event).
- Return 409 for a key reused with a *different* payload (store a hash), 200 with the first
  result for an identical replay. Test both.
- Do not leak SQL errors to the client; map to `{ error: "..." }` with a 4xx/5xx.
- `GET [id]` on an archived row returns it with `archivedAt` set; only `?includeArchived=0`
  filters it out of lists.

## Acceptance

- Routes are drivable with `curl` against a dev server with a temp `LH_DATA_DIR`.
- Duplicate POST with one key → one row, identical response.
- `waffle-changed` observed by a listener registered through `src/core/events.ts`.
- Full gates green.

Record the route list and the event name in the progress report §8.
