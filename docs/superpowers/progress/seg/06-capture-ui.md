# Segment 06 — Capture UI + outbox

status: done
commits: 5aefb46,3309d26,6271e69,f262691,e0fd4e1
gates: tsc=0 eslint=0 tests=58/58
evidence: NODE_ENV=test node node_modules/tsx/dist/cli.mjs --test tests/waffle-nav.test.tsx tests/capture-dialog.test.tsx tests/outbox.test.ts tests/outbox-drain.test.ts tests/inbox-list.test.tsx -> 58 pass; acceptance pinned in outbox-drain.test.ts (host down -> queued, host back -> one Inbox row via the real POST/GET handlers)

## Tasks

- [x] 06.1 Gold tokens, nav, `/graph` move, settings section stubs + registration
- [x] 06.2 Capture dialog
- [x] 06.3 Inbox + entry drawer
- [x] 06.4 Outbox drain + offline badge

## Notes

- 06.1 landed: tokens in `:root`/`.dark` + `@theme inline` (`text-lh-gold`,
  `border-l-lh-gold`, `bg-p1`…); `/` is the Today placeholder, `/graph` is the old
  `Home` page. `components/waffle/nav.tsx` exports the presentational `WaffleNav`
  (render-pinned) + `WaffleNavBlock` (pathname + window events).
- Capture open seam for segment 10: dispatch `lh:kbd-capture` (auto-detect) and
  `lh:kbd-quick-add` (Task chip preselected) from the keyboard registry; the nav
  itself dispatches `lh:waffle-capture`. The dialog (06.2) listens to all four.
- Settings: `settings-dialog.tsx` registers Providers, Agent, Appearance, Graph,
  Waffle, Study, Calendar, ML, Remote devices, Keyboard, General. Stub files export
  `WaffleSection` / `StudySection` / `CalendarSection` / `MlSection` — 08/12/14/16
  replace one body each and keep the export name.
- 06.2 landed: `lib/outbox.ts` (IndexedDB in the browser, memory in tests; one
  Idempotency-Key per op, FIFO drain, transient stop, 4xx park), `capture-dialog.tsx`
  (outbox-first save, 10 s Saved/Queued · Undo, preference `why` PATCH, guarded
  "seen before" probe) and `type-chips.tsx`. `CaptureProvider` mounts once in
  `AppShell`; it hears `lh:waffle-capture` / `lh:waffle-quick-add` and the
  `lh:kbd-capture` / `lh:kbd-quick-add` registry spellings.
- GAP for segment 09/10: the entries list route returns no linked task, so the
  Inbox row's task badge/checkbox (06.3) is render-only (`InboxItem.task`) until a
  task source is wired. Also the preview's `#project`/`@label` tokens stay text
  until the dialog receives the project/label vocabularies (props exist).
- 06.3 landed: `inbox-list.tsx` (pure `InboxList` + connected `InboxSurface`,
  day-grouping helpers, `waffle-changed` refetch) and `entry-drawer.tsx`
  (`ENTRY_KIND_LABEL` is the one kind-name map; body/why/tags/collection/task/
  read-only activity + copy). `/inbox` mounts the surface; `/memory` is the quiet
  placeholder (collections/links land with search).
- 06.4 landed: `offline-badge.tsx` (`OfflineBadge` + the window's single
  `useOutboxDrain` loop: mount, `online`, outbox-changed, 30 s heartbeat; backoff
  1/2/4/…/30 s). The drain loop lives in `WaffleNavBlock` because the sidebar is
  always mounted. `sendOutboxOp`/`takeOutboxResult` are exported from
  `capture-dialog.tsx` (it owns the POST wire contract); `offline-badge` imports
  them, so there is no import cycle.
- Acceptance pinned hermetically in `tests/outbox-drain.test.ts`: the transport
  fails (host down) → op stays queued and `pendingCount()` is the badge number;
  the real `POST/GET /api/waffle/entries` handlers then create exactly one row and
  the replay with the same key writes nothing.
- FOR SEGMENT 10: `components/keyboard-shortcuts.tsx`'s `jump-graph` still
  `router.push("/")` — after this move that is Today; the graph home is
  `/graph` (the wordmark already points there). Add `capture`/`quick-add` to the
  registry dispatching `lh:kbd-capture` / `lh:kbd-quick-add`, and retarget the
  graph jump.
- Notes on presentation: the `Saved · Undo` affordance is the dialog's own status
  row (10 s window), not a floating toast — same behaviour, no new layer. `/memory`
  is a quiet placeholder because collections/links are not in this segment.
- Pre-existing tests/chatgpt-connection-ui.test.tsx asserted the pre-waffle settings nav order; updated to include the four stub sections (waffle, study, calendar, ml) — ownership gap, conductor-authorized.
- `src/core/index.ts` appended named type re-exports (not `export *`) because
  `waffle/types.ts` also exports `SearchHit`, which `src/core/search.ts` owns; a
  star export would make the barrel ambiguous.

## Blocked
(nothing)

## Deviations
(none)
