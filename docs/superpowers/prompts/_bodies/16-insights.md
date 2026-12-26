---
# SEGMENT 16 — Insights and resurfacing

**Prompt id:** `16-insights` · **Depends on:** 10, 11 · **Unblocks:** 21
**Estimated work:** ~60k tokens · **Plan:** "Segment 16"

## Why

Two quiet payoffs: a weekly card that says how the week actually went (no score, no shame),
and a resurfacing card that brings back things the owner solved and forgot.

## Your tasks

### 16.1 — weekly stats

**Create:** `src/server/waffle/insights.ts`, `app/api/waffle/insights/route.ts`;
`tests/waffle-insights.test.ts`.

```ts
export interface WeekStats { completed: number; captured: number; added: number; overdueTrend: number; perCourse: { courseId: string; code: string; open: number }[] }
export function weekStats(now: Date, timeZone: string): WeekStats;
```

- Windows are local weeks (Mon–Sun) in the context timezone.
- Counts come from `task_completions`, `entries`, `tasks`; no score, no streak.
- Empty week → zeros, never nulls. A course with no tasks is absent, not zero.
- Route is read-only, no idempotency key.

### 16.2 — resurfacing selection

**Create:** `src/core/waffle/resurface.ts`; **modify**
`components/waffle/today-view.tsx`; `tests/waffle-resurface.test.ts`.

```ts
export function pickResurfaced(input: { candidates: Entry[]; thisWeekText: string; now: Date; recentlyShown: string[]; count?: number }): Entry[];
```

- Deterministic for a given input (sort by score then id; no `Math.random`).
- Prefer entries older than 30 days whose text overlaps this week's task titles (token
  overlap, stop-worded), then older entries with a `why`.
- Never the same entry twice within 14 days (`recentlyShown`).
- Render three rows; a dismiss stores the ids in local storage so it survives a reload.

### 16.3 — the card and the settings section

**Create:** `components/waffle/insights-card.tsx`; **replace the stub**
`components/settings/waffle-section.tsx` (segment 06 created it; you own that file now — do
not edit `settings-dialog.tsx`); `tests/insights-card.test.tsx`.

- The card collapses; four numbers in mono; one quiet sentence of interpretation; never red.
- The Waffle settings section edits: smart dates, default capture kind, default reminder
  offset, default snooze, quiet hours, resurface on/off. All through the existing settings
  write seam.
- No new settings UI patterns; copy the controls from `keys-section.tsx`.

## Pitfalls

- Do not compute stats in the route with raw SQL that duplicates the module — one place.
- `Date` windows: compute the local Monday 00:00 from `Intl` parts, then UTC instants.
- Resurfacing must be cheap: pass at most 200 candidates from the server (a query, not all
  entries).
- Copy tone: "3 things you solved" not "you have not touched these in 40 days". No nudging.

## Acceptance

- A seeded week yields believable numbers; an empty week yields zeros.
- Same input → same three resurfaced entries (run the test twice).
- Full gates green.
