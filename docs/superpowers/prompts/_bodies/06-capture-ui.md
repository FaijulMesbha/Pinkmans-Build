---
# SEGMENT 06 — UI foundation, capture dialog, inbox, outbox

**Prompt id:** `06-capture-ui` · **Depends on:** 05 · **Unblocks:** 07, 10, 14, 16
**Estimated work:** ~130k tokens · **Plan:** "Segment 06"

## Why

This is the habit surface: capture in under ten seconds, see everything in one log, never
lose a thought when the host is away. The design's whole point stands or falls here.

## Read before you code

- `app/AGENTS.md` requires you to read the bundled Next.js 16 docs before writing framework
  code: `app/node_modules/next/dist/docs/`. This version has breaking changes; do not write
  from memory.
- Study two existing surfaces first: `components/settings/settings-dialog.tsx` (a centered
  portal dialog with a left nav) and `components/extraction-log-panel.tsx` (a right drawer
  that only fetches while open). Match their idioms.

## Your tasks

### 06.1 — gold tokens, nav block, `/` → Today, `/graph`

**Modify:** `app/globals.css` (add `--lh-gold: #f5b841`, `--lh-gold-soft: #f5b8411f`,
`--lh-gold-line: #f5b84166`, and `--lh-p1: #e5484d`, `--lh-p2: #f76b15`,
`--lh-p3: #3e63dd`, `--lh-p4: #6e6e6e`; expose the ones that need utilities through
`@theme inline` exactly like the existing tokens).
**Create:** `components/waffle/nav.tsx`, `components/waffle/empty-surface.tsx`,
`app/graph/page.tsx` (move the current `app/page.tsx` content there).
**Modify:** `app/page.tsx` (becomes the Today surface — for now the placeholder from
`empty-surface.tsx` with the real view landing in segment 10), `components/sidebar.tsx`
(the new block above the sessions list).

Nav rows, in order: `Today` `/`, `Inbox` `/inbox`, `Tasks` `/tasks`, `Memory` `/memory`,
`Academic` `/academic`, then a collapsible `Projects` list (empty until segment 09), then
pinned saved views (empty for now). A hairline separates them from the existing
Teaching/Practice filter and sessions. Use the sidebar's existing row language (mono, 11px
uppercase headers, active = `bg-accent`); the active indicator gets a 2px gold left rule,
nowhere else.

**Settings sections (you own `settings-dialog.tsx` for the whole project):** add the four
section entries `Waffle`, `Study`, `Calendar`, `ML` to its nav, importing
`components/settings/{waffle,calendar,ml,study}-section.tsx`. Create those four files as
**stubs** this segment — each exports a component rendering one quiet line ("Not configured
yet."). Segments 08 (ml), 12 (calendar), 14 (study) and 16 (waffle) replace exactly one stub
each; nobody else edits `settings-dialog.tsx`. Keep the section order: Providers, Agent,
Appearance, Graph, Waffle, Study, Calendar, ML, Remote devices, Keyboard, General.

`/graph` must render exactly what `/` renders today (same `Home` component, same
`dynamic = "force-dynamic"` and settings reads). Do not change `Home`.

### 06.2 — the capture dialog

**Create:** `components/waffle/capture-dialog.tsx`, `components/waffle/type-chips.tsx`,
`lib/outbox.ts`; **create** `tests/capture-dialog.test.tsx`, `tests/outbox.test.ts`.

Behaviour:
- Opens from `⌘⇧Space`, from `Q` (task chip preselected), from the gold `+` button, and from
  a nav "Capture" row.
- One prose textarea (the `lh-input` class), type chips `Task · Solution · Preference ·
  Note · Win`, a mono preview line built from the pure parser (`Sat 8 Nov, 17:00 · #math201
  · P2`), photo and mic buttons (disabled with a "coming in segment 07/08" title until
  then), Enter saves, Escape closes, a 10-second `Saved · Undo` toast.
- After a preference save only: an inline optional "What did you like about it?" input that
  PATCHes the entry. It never blocks.
- "Seen before" strip after save: call the search API for the new entry's text and render up
  to 3 results. It is absent until segment 15 ships embeddings; guard with a feature check,
  do not build search here.
- The dialog is a client component in a portal, centered, same widths as the settings
  dialog, and must not steal focus from the textarea on re-render.

`lib/outbox.ts` is the client queue. Keep it pure and injectable:

```ts
export interface OutboxStorage { get(key: string): Promise<string | null>; set(key: string, v: string): Promise<void> }
export function enqueue(op: OutboxOp): Promise<void>;
export function drain(send: (op: OutboxOp) => Promise<{ ok: boolean; retry: boolean; message?: string }>): Promise<DrainResult>;
export function pendingCount(): Promise<number>;
```

Storage: IndexedDB in the browser, in-memory in tests. The op carries an `idempotencyKey`
generated once at enqueue time.

### 06.3 — inbox and entry drawer

**Create:** `components/waffle/inbox-list.tsx`, `components/waffle/entry-drawer.tsx`,
`app/inbox/page.tsx`, `app/memory/page.tsx`; `tests/inbox-list.test.tsx`.

- Rows: date (mono, 11px), title (prose, 14px), kind dot, one italic muted `why` line,
  a small task badge + inline checkbox when the entry has a linked task.
- Group by day; the list is chronological; the pinned star uses gold.
- Drawer from the right (same shape as the extraction log panel): body prose, why, tags,
  collection, linked task, activity (read-only), and a "copy text" action.
- Empty state: one quiet line and the capture hint. No illustrations.

### 06.4 — outbox drain and the offline badge

**Create:** `components/waffle/offline-badge.tsx`, `tests/outbox-drain.test.ts`.

- Drain on mount, on `online`, and every 30s while pending > 0.
- Retry with exponential backoff (1s, 2s, 4s, capped 30s); a 4xx validation error parks the
  op with a readable message instead of retrying forever.
- Preserve order; never drop an op on a transient failure.
- The badge sits next to the nav Capture row: `n queued` in gold, hidden at zero.
- A drained capture must appear in the Inbox exactly once (the key does the work).

## Pitfalls

- Server components cannot use hooks or IndexedDB. Mark the interactive files `"use client"`.
- `renderToStaticMarkup` tests need `(globalThis as Record<string, unknown>).React = React;`
  before importing a component — copy the pattern from `tests/extraction-log-panel.test.tsx`.
- The dialog is rendered inside `AppShell`; the existing sidebar already owns the portal
  provider pattern — do not create a second one.
- Do not add a global keydown listener per component; use the existing keyboard registry
  (`components/keyboard-shortcuts.tsx`) and let segment 10 extend it.
- Never use `window`/`document` at module scope (SSR).
- No focus rings: the no-ring law is global; the textarea's affordance is a 1px gold border
  on `:focus-within`, not an outline.
- The gold accent appears **only** on the five surfaces in design §12.2.

## Acceptance

- With the server stopped, a capture stays queued and the badge shows it; with the server
  back, it appears once in the Inbox.
- The nav shows the new rows; `/` is Today; `/graph` is the old home.
- Render pins pass; full gates green.
