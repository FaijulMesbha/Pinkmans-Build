# Segment 04 — Recurrence

status: done
commits: ee716b4, 96798c7, ca8e142
gates: tsc=0 eslint=0 tests=94/94
evidence: node node_modules/tsx/dist/cli.mjs --test tests/waffle-rrule-parse.test.ts tests/waffle-recurrence.test.ts tests/waffle-reminder-time.test.ts -> 94/94; node node_modules/typescript/bin/tsc --noEmit -> 0; node node_modules/eslint/bin/eslint.js . -> 0

## Tasks

- [x] 04.1 RRULE subset parser
- [x] 04.2 Fixed-schedule expansion
- [x] 04.3 Completion-based expansion
- [x] 04.4 `nextFire` for all reminder kinds

## Notes

Contracts for segments 09 (tasks/reminders), 11 (scheduler) and 12 (Google):

- `nextOccurrence(rule, mode, after, {dtstart, timeZone, completedAt?})`
  - `dtstart` is an ISO-8601 instant (`Z` or `±HH:MM`) **or** a local
    `YYYY-MM-DD` (local midnight in `timeZone`). Segment 09 should store
    `task.recurrenceDtstart = task.dueAt` so the time of day is preserved;
    `starting <date>` already becomes `dueAt` through the parser (03).
  - fixed mode returns the first occurrence strictly after `after`
    **on a later local day** ("next schedule point after now; if that is
    today, it is tomorrow" — Todoist, brief 04.3). HOURLY is the exception:
    strict ordering only. Pass the completion instant as `after`.
  - completion mode (`every!`) ignores the schedule and anchors on
    `opts.completedAt ?? after`; it never returns an instant ≤ `completedAt`.
    Weekly `BYDAY` scans forward to the next listed weekday; monthly/yearly
    step one interval from the completion and then apply `BYDAY`/`BYMONTHDAY`
    (clamped).
  - returns `null` when COUNT/UNTIL exhausts the series.
- `nextRuleOccurrence(rule, after, {dtstart, timeZone})` (extra export) is the
  strict-first-after expander without the day rule; `nextFire` uses it so a
  recurring reminder can still fire later the same day.
- `occurrences(rule, from, to, {dtstart, timeZone, limit?})` is inclusive of
  both edges, COUNT counts from DTSTART (occurrences before `from` still
  count), UNTIL is inclusive of the local day, default limit 500, hard cap
  5000, and the walk is bounded by 20 000 periods / 100 000 hourly steps.
- `parseRule` accepts the subset in the file header and is case-insensitive;
  `RRule.until` is normalised to `YYYY-MM-DD`, `serializeRule` prints it in
  RFC basic form (`UNTIL=20261231`) and omits `INTERVAL=1`. BYDAY ordinals
  are ±1…±5, weekday 1 = Monday.
- `nextFire` precedence: disabled → null; `snoozed_until` strictly after
  `after` → the snooze; absolute → the trigger instant even when it is in the
  past (so the scheduler can catch up); relative → due − `offset_min`
  (`offset_min` null counts as 0) and null without a due time; recurring →
  its own RRULE from `rruleDtstart ?? createdAt`, null if the stored rule is
  unexpandable; location → null on the host.
- All-day relative reminders (automatic R1, offset 30) fire at 09:00 local on
  the due date, **not** 23:30 the evening before (brief 04.4; see the
  deviation below about plan 04.4).

No new dependencies. The timezone bridge is duplicated from `nlp.ts` inside
`recurrence.ts` because segment 04 may not modify segment 03's file; the two
implementations are the same `Intl.DateTimeFormat` parts algorithm.

## Blocked

(nothing)

## Deviations

Plan task 04.4 said a relative reminder on an all-day task "returns null and
the task falls back to an all-day reminder at 09:00 local", while segment
brief 04.4 says it "fires at 09:00 local on the due date ... Pin this in a
test". The fallback was to live in no segment, and `nextFire` is the only
place reminder time is computed (plan self-review), so the brief's behaviour
is the one implemented and pinned.

<!-- WAVE:DEVIATION
id: 17
decision: A relative reminder on an all-day task fires at 09:00 local on the due date; nextFire returns that instant instead of null.
reasoning: Segment brief 04.4 pins 09:00 local and rejects 23:30 the day before; plan 04.4 instead returns null and assumes a fallback that no segment implements, so following it would silently lose all-day reminders.
when: 2026-11-01
-->
