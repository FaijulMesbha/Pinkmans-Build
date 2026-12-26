# Segment 03 — Parser

status: done
commits: 743ab20, 91a068e, 7f96914, 27f658f, 66b4e77
gates: tsc=0 eslint=0 tests=150/150
evidence: node node_modules/tsx/dist/cli.mjs --test tests/waffle-{ids,nlp-dates,nlp-tokens,nlp-recurrence,capture}.test.ts -> 150/150; node node_modules/typescript/bin/tsc --noEmit -> 0; node node_modules/eslint/bin/eslint.js . -> 0

## Tasks

- [x] 03.1 Types + ids + order keys
- [x] 03.2 Date parsing
- [x] 03.3 Time/priority/project/label + title rebuild
- [x] 03.4 Recurrence detection
- [x] 03.5 Classification + `buildCapture`

## Notes

Parser complete: `src/core/waffle/nlp.ts` (types, timezone bridge, one anchored
matcher per vocabulary entry, left-to-right longest-match scan, title rebuild)
and `src/core/waffle/capture.ts` (`classify`, `buildCapture`). Contracts hold:
`parseCapture` always returns `kind: "capture"`; `buildCapture` returns the
`parsed` snapshot with the final kind patched in. `dueAt` is `toISOString()`
UTC. Project/label token values are record ids; date token value is the local
`YYYY-MM-DD`; time is `HH:MM`; recurrence is the RRULE.

Behaviour the design/brief left unpinned, chosen here (all table-pinned):

- `tonight` = today 21:00 (`dueHasTime: true`); an explicit time token
  overrides it. A phrase that is only tokens keeps the original text as the
  title (brief's empty-title rule).
- `next <weekday>` is strictly after today (Friday + "next friday" = +7);
  `this <weekday>` and a bare weekday are the coming occurrence (today if it
  is that weekday).
- A time with no date is the next time that time comes round: today unless it
  has already passed (strictly before `now`). With a date it is that date.
- `the Nth` = this month if the day has not passed, else the next month that
  actually has that day; `in N months` clamps at month end; month/day without
  a year rolls to next year, leap days included; `D/M` is day-first.
- Unknown/ambiguous `#`/`@` names stay in the title (no invented records).
  First project wins; labels are unique, first-seen order; `#` only matches
  projects and `@` only labels.
- Recurrence never expands dates. `dueAt` comes from `starting <date>`, an
  explicit date token, or a time token — otherwise null. `for N units` becomes
  `COUNT` converted per frequency (daily: N*7 for weeks; weekly: N; etc.);
  if both `for` and `until` appear, `COUNT` wins so no rule carries both.
- Boundaries use `\p{L}\p{N}\p{M}` (not just L/N). The extra `\p{M}` keeps
  Bangla combining marks inside the word, which is what keeps the acceptance's
  Bangla title byte-identical (`@কাজ` was otherwise split at the vowel sign).
- Preference/solution words win over a date: the capture stays a memory and is
  not actionable.

Open question for the wave merge (segment 05 consumes it): segment brief/plan
03.5 list the actionable triggers as date/time/recurrence/priority only, while
design §8.1's prose also names "a project". `hasTemporal` in `capture.ts`
implements the brief/plan, so a project-only capture ("buy milk #shopping")
creates no task. If the design line is the intent, add a project-token check to
`hasTemporal` in `src/core/waffle/capture.ts` (one line) and add a test row.

## Blocked

(nothing)

## Deviations

(none)
