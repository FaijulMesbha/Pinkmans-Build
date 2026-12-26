# Segment 16 — Insights

status: done
commits: 28745c1, 848ecb2, bc81fe8, 70d3e7f
gates: tsc=0 eslint=0 tests=38/38 (waffle-insights 14, waffle-resurface 11, insights-card 13)
evidence: node node_modules/tsx/dist/cli.mjs --test tests/waffle-insights.test.ts tests/waffle-resurface.test.ts tests/insights-card.test.tsx -> 38/38; node node_modules/typescript/bin/tsc --noEmit -> 0; node node_modules/eslint/bin/eslint.js . -> 0; neighbours unchanged (tests/waffle-today.test.tsx + tests/render-settings.test.tsx + tests/waffle-nav.test.tsx -> 45/45)

## Tasks

- [x] 16.1 Weekly stats
- [x] 16.2 Resurfacing selection
- [x] 16.3 Card + settings toggle

## Notes

**What landed (three code commits + this file).**
- `src/core/waffle/resurface.ts` (pure; appended at the END of `src/core/index.ts`,
  merge=union): `pickResurfaced` — tiers (old + stop-worded token overlap › old + `why` ›
  old), score then id, no `Math.random`, no ambient clock; `recentResurfacedIds` (14-day
  prune of the shown log); `isResurfaceDay` (Mondays/Thursdays in the context zone);
  `resurfaceTokens`; `isoWeekdayOf`; `RESURFACE_MIN_AGE_DAYS` / `RESURFACE_WINDOW_DAYS` /
  `RESURFACE_COUNT`.
- `src/server/waffle/insights.ts` (appended at the END of `src/server/index.ts`,
  merge=union): the brief's `WeekStats` + `weekStats(now, timeZone)` exactly; `weekWindow`
  (local Monday 00:00 → next Monday 00:00, `Intl` parts → UTC instants); `resurfaceFeed`
  (≤ 200 old, unarchived entries + this week's task titles; empty/`enabled:false` when the
  Settings toggle is off); the Waffle-section write seam (`waffleSettings`,
  `waffleSettingsPatchFrom`, `updateWaffleSettings`).
- Routes: `GET /api/waffle/insights`, `GET /api/waffle/insights/resurface`,
  `GET|PATCH /api/waffle/insights/settings`. Read-only stats/feed; the settings PATCH is a
  replace-whole record write through `src/store/settings.ts`.
- `components/waffle/insights-card.tsx`: `InsightsCard` (native `<details>`, four mono
  numbers, one quiet sentence, per-course line, never red), `InsightsCardHost` (one read on
  mount), `ResurfacedRows` (three rows + "Not now"), `ResurfacedCard` (fetch → Mon/Thu gate →
  pick → record), and the localStorage seam `readResurfaceLog` / `recordResurfaced`
  (`lh:waffle-resurfaced`, `{id, at}` rows, pruned to the 14-day window on write). Showing
  records the ids, so a reload rotates the three; dismiss records them again (idempotent).
- `components/settings/waffle-section.tsx` — replaces 06's stub (export name unchanged):
  smart dates, default capture kind, reminder offset, snooze default, quiet hours (+ P1
  exempt), resurfacing on/off. Read = `GET /api/settings` + browser-safe `resolveWaffle`;
  write = `PATCH /api/waffle/insights/settings` (house kit only: Group/Row/Toggle/ThinSelect/
  CommitInput).
- `components/waffle/today-view.tsx` (segment-10 file, additive only): one import, an
  optional `insights?: ReactNode` slot rendered above NOW, and TodaySurface fills
  `insights={<InsightsCardHost />}` + `resurfaced={<ResurfacedCard onOpen={setSelectedEntry} />}`.
  NOW/NEXT/CAPTURED/RESURFACED order, headings and the ⌘K non-binding are untouched.

**Definitions the design did not spell out** (local interpretations of the brief's field
names; no behaviour change elsewhere):
- `completed` = `task_completions` rows inside the local week (recursive completions count
  once each). `captured` = entries created inside the week. `added` = task rows created
  inside the week (subtasks included — they are rows).
- `overdueTrend` = open overdue now − open overdue at Monday 00:00 (positive = the pile
  grew; a task finished during the week counted as overdue at Monday). The card's fourth
  number is this signed change, labelled "Overdue"; the sentence interprets added vs
  finished (`weekSentence`), never age or shame.
- `perCourse.open` = a course's OPEN tasks reached through `assessments.task_id` (a task has
  no course id; the academic link is the only honest one). Archived courses/tasks excluded;
  a course with none is absent. Ordered `open` desc, then `code`.
- Empty week = `{ completed: 0, captured: 0, added: 0, overdueTrend: 0, perCourse: [] }` and
  exactly five keys (no score/streak field exists).

**Mounting.** The design says the "This week" card sits at the top of Tasks; no `/tasks`
page exists in this segment's ownership (segment 10's known page gap), so it is mounted at
the top of Today — the task surface `/` actually renders — through the new optional slot.
Known gap: on a completely empty day TodaySurface renders `EmptySurface` instead of
`TodayView`, so neither card shows that day; the components are exported and tested for the
page that eventually owns the list view.

**Settings seam / signal.** `PUT /api/settings/[section]` does not register a `waffle`
section (settings-body.ts is another segment's file), so the section writes through
`PATCH /api/waffle/insights/settings` — the Calendar section's precedent, recorded as
deviation 28. `notifySettingsSaved` is not called: the `SettingsSection` union in
`components/settings-signal.ts` has no `"waffle"` member and that file is not ours; the
section re-reads on mount, and the resurface card reads its own feed on mount.

**Tests.** `tests/waffle-insights.test.ts` (14): seeded week numbers (finished 1, captured
3, added 3, overdueTrend 1, MATH201 open 2), exact five-field shape, determinism, empty
week zeros not nulls, GET route read-only, feed (old/unarchived only, ≤200 cap, off toggle,
route), settings seam (defaults, six-key PATCH persistence, 400s, no write on refusal).
`tests/waffle-resurface.test.ts` (11): same input twice + reordered candidates, tier order,
overlap count, stop words, <30-day exclusion, archived, recent exclusion, count, junk pool,
14-day prune, Mon/Thu gate. `tests/insights-card.test.tsx` (13): collapse markup, four
numbers, never red, empty week, sentence/formatters, three rows + dismiss, no scolding copy,
the localStorage reload/prune/junk path, TodayView's new slot, settings SSR loading state.
Neighbour files touched by the edits were run separately: waffle-today + render-settings +
waffle-nav 45/45 (the full suite stays the wave merge's job).

## Blocked

(nothing)

## Deviations

<!-- WAVE:DEVIATION
id: 28
decision: Settings → Waffle writes its six keys through PATCH /api/waffle/insights/settings (read: the generic GET /api/settings record), merging into the one settings record; the `waffle` section still has no registered PUT /api/settings/[section].
reasoning: PUT /api/settings/[section] only accepts the SETTINGS_SECTIONS parsers and `waffle` is not one of them (src/server/settings-body.ts is outside this segment's ownership), while brief 16.3 requires the section's controls to write the waffle settings block. The route lives under app/api/waffle/insights/**, which this segment owns, and follows the Calendar section's PATCH /api/waffle/calendar/settings precedent; settings are replace-whole so no Idempotency-Key is taken (the generic section PUT takes none either).
when: 2026-11-01
-->
