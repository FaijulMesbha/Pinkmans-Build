---
# SEGMENT 04 — Recurrence and reminder time

**Prompt id:** `04-recurrence` · **Depends on:** 03 · **Unblocks:** 09, 11, 12
**Estimated work:** ~80k tokens · **Plan:** "Segment 04"

## Why

Recurring tasks are the feature the owner uses most, and they are where naive code breaks:
month ends, leap years, `every!` after a late completion, reminders that must not double
fire. This segment is pure math with a table of tests.

## Your tasks

### 04.1 — RRULE subset parser

**Create:** `src/core/waffle/recurrence.ts`, `tests/waffle-rrule-parse.test.ts`.

```ts
export interface RRule { freq: "HOURLY"|"DAILY"|"WEEKLY"|"MONTHLY"|"YEARLY"; interval: number; byDay?: { ordinal?: number; weekday: number }[]; byMonthDay?: number[]; byMonth?: number[]; count?: number; until?: string }
export function parseRule(rule: string): RRule;   // throws on unknown parts
export function serializeRule(r: RRule): string;
```

Weekday numbers: Monday = 1 … Sunday = 7. Accept `BYDAY=MO,WE`, `2TU`, `-1FR`.
Reject `FREQ=SECONDLY`, `FREQ=MINUTELY`, `COUNT` together with `UNTIL`, and malformed
`BYDAY`. Round-trip every rule the parser accepts.

### 04.2 — fixed-schedule expansion

```ts
export function nextOccurrence(rule: string, mode: "fixed"|"completion", after: Date,
  opts: { dtstart: string; timeZone: string; completedAt?: Date }): Date | null;
export function occurrences(rule: string, from: Date, to: Date,
  opts: { dtstart: string; timeZone: string; limit?: number }): Date[];
```

Rules to encode and test:
- `nextOccurrence` returns the first occurrence **strictly after** `after`.
- Monthly on the 31st: Jan 31 → Feb 28/29 → Mar 31 (clamp, then return to the anchor day —
  do not drift to the 28th forever).
- Yearly on 29 Feb: only leap years.
- `BYDAY=2TU`: second Tuesday of the month; `-1FR`: last Friday.
- `UNTIL` is inclusive of the local day; `COUNT` limits total occurrences from `DTSTART`.
- Weekly `BYDAY=MO,WE,FR` ordered within the week; week starts Monday.
- Hourly across midnight; interval 3 weekly.
- Everything computed in the context timezone via `Intl` parts, never host-local
  `Date` setters.

### 04.3 — completion-based expansion

- `every!` (`mode: "completion"`) anchors on `completedAt`, not on the schedule.
- `every! 3 days` completed two days late → completion + 3 days.
- `every! weekday` completed Saturday → Monday.
- A fixed task completed after its occurrence → the next occurrence is the next schedule
  point **after now**, and if that is today, it is tomorrow (Todoist's rule, matched
  deliberately — the owner asked for it).
- Completion mode never returns a date ≤ `completedAt`.

### 04.4 — `nextFire` for every reminder kind

**Create:** `src/core/waffle/reminder-time.ts`, `tests/waffle-reminder-time.test.ts`.

```ts
export function nextFire(reminder: Reminder, task: Task | null, after: Date, timeZone: string): Date | null;
```

- `absolute` → the trigger instant.
- `relative` → due − `offset_min`; null when the task has no `due_at`.
- `recurring` → the reminder's own RRULE, expanded from `after`.
- `location` → **null** on the host; the phone owns geofences.
- `snoozed_until` wins over everything when it is in the future.
- disabled (`enabled = 0`) → null.
- All-day task + automatic reminder (offset 30): fires at **09:00 local** on the due date,
  not at 23:30 the day before. Pin this in a test.

## Pitfalls

- `Date.prototype.setMonth` overflows (31 Jan + 1 month = 3 Mar). Use parts.
- `Date.parse("2026-11-05")` is UTC, while `new Date(2026, 10, 5)` is host-local. Neither
  is allowed. Build from parts.
- Do not use any date library. If you believe you need one, stop and ask.
- `occurrences` must be deterministic and bounded: honor `limit`, and never loop more than
  a few thousand iterations without returning.
- Month-end clamping rule: keep the anchor day; only the *displayed* occurrence clamps.

## Acceptance

- Table tests cover: 31 Jan monthly, 29 Feb yearly, `+1MO`, `-1FR`, MO/WE/FR, COUNT, UNTIL,
  hourly across midnight, interval 3, `every!` late, overdue fixed, all-day reminder at
  09:00, snoozed precedence.
- Full gates green.
