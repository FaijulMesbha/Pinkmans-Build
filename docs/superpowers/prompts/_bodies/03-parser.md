---
# SEGMENT 03 — Parser: natural-language capture

**Prompt id:** `03-parser` · **Depends on:** 02 · **Unblocks:** 05, 06, 09, 10
**Estimated work:** ~110k tokens · **Plan:** "Segment 03"

## Why

One parser feeds the capture box, Quick Add, and the API. It is pure, clock-injected,
timezone-injected, and table-tested. If it guesses, everything downstream guesses.

## Your tasks

### 03.1 — types, ids, order keys

**Create:** `src/core/waffle/types.ts`, `src/core/waffle/ids.ts`, `tests/waffle-ids.test.ts`.

Types mirror design §7.2 in camelCase: `Entry`, `EntryMedia`, `Task`, `Reminder`, `Project`,
`Section`, `Label`, `SavedView`, `Term`, `Course`, `ClassBlock`, `Assessment`, `Reading`,
`Lecture`, `NotificationRow`, `SearchHit`. Add `EntryKind` and
`OwnerType = "entry" | "task" | "course" | "assessment" | "reading" | "lecture"`.

`newId(now: number, rand?: () => number): string` — time-ordered base32 (10 chars time +
10 chars random is fine), lexicographically sortable by creation time.
`orderKey(a: string | null, b: string | null): string` — fractional index; random mid-key
for `(null, null)`, midpoint between `a` and `b` otherwise.

Test: 200 random insertions keep the list sorted; `newId` sorts by time.

### 03.2 — date parsing

**Create:** `src/core/waffle/nlp.ts`, `tests/waffle-nlp-dates.test.ts`.

Export exactly:

```ts
export interface ParseContext { now: Date; timeZone: string; projects: {id:string;name:string}[]; labels: {id:string;name:string}[]; smartDates: boolean }
export interface ParsedToken { kind: "date"|"time"|"recurrence"|"priority"|"project"|"label"; start: number; end: number; value: string }
export interface ParsedCapture { title: string; kind: EntryKind; dueAt: string | null; dueHasTime: boolean; recurrenceRule: string | null; recurrenceMode: "fixed"|"completion"|null; priority: 1|2|3|4; projectId: string | null; labelIds: string[]; reminderOffsetMin: number | null; tokens: ParsedToken[] }
export function parseCapture(text: string, ctx: ParseContext): ParsedCapture;
```

Date vocabulary: `today`, `tonight`, `tomorrow`, `tmrw`, weekday names and 3-letter
abbreviations (mon…sun), `next <weekday>`, `this <weekday>`, `<month> <day>`, `<day> <month>`,
`YYYY-MM-DD`, `D/M`, `D/M/YYYY`, `in N days|weeks|months`, `end of month`, `the Nth`.

Design decisions to encode (and test):
- `next friday` on a Friday means **+7 days**, not today. `this friday` means the coming
  Friday (today if it is Friday).
- `12/11` is **12 November** (day-first, the owner's locale).
- A date phrase with no time is an **all-day** due (`dueHasTime: false`, `dueAt` at local
  00:00 converted to UTC).
- `smartDates: false` disables date, time and recurrence recognition; priority/project/
  label tokens keep working.
- Never parse a date phrase inside a word: require Unicode-aware boundaries
  (`(?<![\p{L}\p{N}])…(?![\p{L}\p{N}])` with the `u` flag).

### 03.3 — time, priority, project, label, title rebuild

Extend the same module; `tests/waffle-nlp-tokens.test.ts`.

- Times: `at 5pm`, `5:30pm`, `17:30`, `noon`, `midnight`, `morning` 09:00, `afternoon`
  14:00, `evening` 19:00, `night` 21:00, `12am`/`12pm` correct.
- Priority: `!1`–`!4`, `p1`–`p4` → 1..4 (default 4). A bare `!` or `!5` is not a priority.
- Project: `#name`, matched case-insensitively against `ctx.projects` by exact name, then
  unique prefix. Unknown `#name` stays in the title (no project is invented).
- Label: `@name`, same matching rule against `ctx.labels`.
- Title: remove every matched token span from the original string, collapse runs of
  whitespace, trim. Token `start`/`end` index the **original** string.
- Must leave intact: `C#`, `user@host`, `wow!`, `#1 priority`, Bangla text, emoji.

### 03.4 — recurrence detection

Extend; `tests/waffle-nlp-recurrence.test.ts`. Emit an RRULE string for segment 04:

| phrase | rule |
|---|---|
| every day / daily | `FREQ=DAILY` |
| every weekday / every workday | `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR` |
| every mon,wed | `FREQ=WEEKLY;BYDAY=MO,WE` |
| every 2nd tue | `FREQ=MONTHLY;BYDAY=2TU` |
| every 3 weeks | `FREQ=WEEKLY;INTERVAL=3` |
| every 12 hours | `FREQ=HOURLY;INTERVAL=12` |
| every last day of month | `FREQ=MONTHLY;BYMONTHDAY=-1` |
| every! 2 days | same rule, `recurrenceMode: "completion"` |
| starting <date> | `recurrenceDtstart` (return it through `ParsedCapture.dueAt` as the first occurrence) |
| until <date> | append `UNTIL=YYYYMMDD` |
| for 3 weeks | append `COUNT=3` (for daily) / compute per frequency |

`every!` sets completion mode; everything else is fixed. The parser does not expand dates;
segment 04 does that.

### 03.5 — classification and `buildCapture`

**Create:** `src/core/waffle/capture.ts`, `tests/waffle-capture.test.ts`.

```ts
export function classify(text: string, chip: EntryKind | null, parsed: ParsedCapture): { kind: EntryKind; actionable: boolean };
export function buildCapture(input: { text: string; chip?: EntryKind | null; ctx: ParseContext }): { parsed: ParsedCapture; kind: EntryKind; actionable: boolean };
```

- An explicit chip wins.
- Otherwise: preference words ("i like", "i love", "liked", "favourite", "favorite") →
  `preference`; solution words ("solved", "fixed", "works now", "the fix was") → `solution`;
  a date/time/recurrence/priority → `capture` **and** `actionable: true`; else `capture`.
- `actionable` is what creates a task in segment 05.

## Pitfalls

- Do not build one giant regex. Scan left to right, match the longest phrase at each
  position, advance. This is what keeps `#1` and `C#` safe.
- Timezone: compute the local date from `ctx.now` with `Intl.DateTimeFormat(..., { timeZone }).formatToParts`,
  then build the UTC instant from those parts. Never rely on the host's local zone.
- Keep `parseCapture` deterministic: same text + same context → identical output, including
  token order.
- The title must never be empty after stripping: if it would be, keep the original text and
  leave the tokens' dates parsed (the user typed only a date; the title becomes the date
  phrase).

## Acceptance

- ~60 table rows pass across the three test files.
- A Bangla sentence with an English date token parses the date and leaves the Bangla text
  byte-identical.
- Full gates green.
