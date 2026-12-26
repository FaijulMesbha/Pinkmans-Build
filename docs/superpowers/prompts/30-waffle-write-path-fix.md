# CONDUCTOR PROMPT — Waffle UI write-path fix (handoff, 2026-11-06)

Paste this whole file into a new ZCode session in `/home/waffle/learnharness-rebuild/app`.
The previous session ran out of context mid-verification. **Do not re-investigate the root
cause — it is proven below.** Resume at "Remaining work", step 1.

## What the owner reported

> "I can delete the current reminder, but neither manually writing, nor clicking one of
> those presets creates a new reminder. clicking complete doesnt save it, clicking
> duplicate doesnt create another entry either. Scour the app extensively, and fix all UI
> issues similar to this. this is simply unacceptable."

## Root cause (PROVEN, do not re-litigate)

The desktop AppImage is in **client mode**: `~/.config/LearnHarness Waffle/main-host.json`
points at `http://100.124.202.57:3081` (the ASUS host, plain HTTP). The host build is
`0.3.10-waffle.0`, source identical to this repo (md5-verified over SSH).

On that origin the browser reports:

```
window.isSecureContext === false
typeof crypto.randomUUID === "undefined"
crypto.randomUUID()  ->  TypeError: crypto.randomUUID is not a function
crypto.getRandomValues -> function
```

`crypto.randomUUID` is **secure-context only**. `app/tasks/page.tsx`'s `taskWrite`
minted the `Idempotency-Key` with it, threw **before `fetch`**, and the surrounding
`try { … } catch { /* offline */ }` swallowed the TypeError. Result on `/tasks`:
Save, Complete, Duplicate, Add reminder silently issued **zero requests**. Delete
worked because it used plain `fetch` with no key. Verified live with Puppeteer: the
preset, Complete and Duplicate clicks produced `[]` non-GET API calls.

Same raw-`randomUUID` bug existed in `components/waffle/project-page.tsx`,
`components/waffle/nav.tsx`, `components/settings/ml-section.tsx`.

Second, independent bug: `/tasks` never passed `onDuplicate`, and several
`TaskDrawer` mounts (project page, course page, search results) left most callbacks
undefined while the drawer still rendered live-looking buttons.

## Changes already made in this working tree (uncommitted)

- `lib/outbox.ts` — `newWriteKey()`: uses `randomUUID` when present, else
  `getRandomValues` hex (`op_<32 hex>`), else a time+random last resort;
  `newOutboxKey()` delegates to it. Comment explains the insecure-context trap.
- `components/waffle/write.ts` (new) — `sendWrite(path, {method, body})` returns
  `{ok:true,status,body}` or `{ok:false,status,message}`; mints the key for POST only;
  parses `{error}`/`{message}` from refusals; `UNREACHABLE_MESSAGE` for network failure.
  No more swallowed writes.
- `components/waffle/task-copy.ts` (new) — `duplicatePayload` moved out of today-view
  so `/tasks` and project/search can use it without importing the Today component.
- `components/waffle/task-drawer.tsx` — new props `writeError`, `writeNotice`,
  `onToggleSubtask`; error/notice lines (`data-testid="task-drawer-error|notice"`);
  Complete/Duplicate/Delete/subtask-add/photo/subtask-checkbox are `disabled` when the
  surface passed no handler; passes `canScheduleRelative={draft.dueDay !== ""}` to the
  reminder editor.
- `components/waffle/reminder-editor.tsx` — `canScheduleRelative` prop: offset presets
  disabled + `data-testid="reminder-needs-due"` hint when the task has no due date;
  when `onAdd` is undefined it shows `reminder-readonly` instead of a dead form.
- `app/tasks/page.tsx` — `taskWrite` → `sendWrite`; `writeError` state; wired
  `onDuplicate`, subtasks (add/remove/toggle), attachments (upload/remove + media
  fetch on drawer open); every handler reports the result.
- `components/waffle/today-view.tsx` — `duplicatePayload` imported from task-copy;
  `sendTaskWrite` now delegates to `sendWrite` and returns `WriteResult`; all drawer
  handlers report failures into `writeError`; added `onToggleSubtask`.
- `components/waffle/project-page.tsx` — `write` → `sendWrite`; added duplicate,
  reminders, subtasks, media, toggle; `writeError` wired.
- `components/waffle/search-results.tsx` — drawer now wired: save (PATCH), complete,
  duplicate (shows "Duplicated — the copy is in Tasks."), delete (closes), add/remove
  reminder; refetches the row after each write.
- `components/waffle/nav.tsx`, `components/settings/ml-section.tsx` — `newWriteKey()`.
- Tests added: `tests/waffle-write.test.ts` (7 pass — insecure-context key, key header
  actually sent, refusal message returned, network message, PATCH/DELETE no key),
  `tests/waffle-drawer-guards.test.tsx` (8 pass — disabled-vs-wired, due-time hint,
  readonly reminder editor, visible error/notice).
- `scripts/ui-write-probe.mjs` (new) — Puppeteer probe against the live host (below).

## Verified so far

- `npx tsc --noEmit` — clean.
- `npx eslint` on every changed file — clean.
- `tests/waffle-write.test.ts` 7/7, `tests/waffle-drawer-guards.test.tsx` 8/8.
- Related existing files (`task-drawer`, `waffle-today`, `search-results`,
  `waffle-project-page`, `outbox`, `capture-dialog`): **53/53 pass**.
- Full suite was started and cancelled by the owner's stop request — **NOT run to
  completion**. Run it first (step 1).

## Remaining work (in order)

1. **Full suite.** From `/home/waffle/learnharness-rebuild/app`:
   `NODE_ENV=test npx tsx --test tests/*.test.ts tests/*.test.tsx`
   Known flake: `chatgpt-auth` fails under full-suite concurrency; re-run it solo
   before debugging. Paste the pass/fail counts — never claim a green gate unseen.
2. **Build + deploy to the ASUS host** (the live app is still the old, broken build
   until this runs):
   `node scripts/host/upgrade.mjs`
   - SSH target is `waffle@100.124.202.57` (key auth works; app dir
     `~/.local/share/waffle/app`; unit `waffle-host`).
   - This runs `next build` + `build-server.mjs` + ML payload verify + rsync +
     `systemctl --user restart waffle-host` + loopback probe. Takes several minutes.
   - The guest floor (`waffle-guest.service`, loopback :3090) is NOT restarted by
     upgrade.mjs; restart it manually only if the guest UI matters.
3. **Prove it on the live UI** with the probe (it uses the Playwright Chromium at
   `~/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`, sets the `lh_device`
   cookie from `main-host.json`, and lists every non-GET `/api/waffle` request):
   ```
   # create a throwaway task first (curl with the device bearer token, as below)
   node scripts/ui-write-probe.mjs zz-ui-probe-delete-me /tasks
   ```
   Expected after the fix: `POST /api/waffle/reminders`, `POST …/complete`,
   `POST /api/waffle/tasks` (duplicate), and the reminder row appears in the drawer.
   If any click still yields no request, the deployed bundle is stale — re-check the
   build, not the source.
4. **Also probe `/` (Today)** with the same script: `node scripts/ui-write-probe.mjs <title> /`
5. **Clean up live data** — delete these before finishing:
   - task `zz-ui-probe-delete-me` (id was `/tmp/zzprobe-id` in the old session; if the
     file is gone, find it by title in `GET /api/waffle/tasks?limit=500`)
   - any duplicate copies created by the probe (title-prefixed `zz-ui-probe-`)
   - reminders created by the probe on that task (deleting the task cascades, verify)
   Bearer-token curl pattern (token from `main-host.json`, never echo it):
   ```
   TOKEN=$(python3 -c "import json;print(json.load(open('/home/waffle/.config/LearnHarness Waffle/main-host.json'))['deviceToken'])")
   curl -s -X DELETE "http://100.124.202.57:3081/api/waffle/tasks/<id>?soft=0" -H "Authorization: Bearer $TOKEN"
   ```
6. **Report to the owner** in plain language: the app was failing on plain-HTTP hosts
   because the key generator is a secure-context API; every write now works and every
   refusal/inability is visible; list the extra fixes (duplicate on /tasks, disabled
   actions where a surface can't act, "before due" reminders need a due date, search
   drawer wired).

## Constraints (non-negotiable, carried from earlier sessions)

- NEVER print/read aloud/copy/trace `auth.json`, `chatgpt-credentials.json`,
  `waffle-host.env`, `waffle-guest.env`, Google service-account keys, `keystore.properties`.
  Existence/size/mode checks only; `grep -o "^[A-Z_]*=" envfile` lists keys safely.
- NEVER run `set -x` while sourcing the host env files.
- NEVER point a unit at `~/.config/LearnHarness`; NEVER point `LH_DATA_DIR` at owner data.
- NEVER `git add -A` / `git add .` / `git commit -a` (repo root contains
  `chatgpt-credentials.json`). Stage explicit paths only. No commits were made in the
  previous session; the working tree has many unrelated pre-existing modifications —
  leave them alone.
- Never run `next dev` on this machine.
- Never claim a gate you did not see; paste counts.
- Do not echo the device token, pairing token or hotspot PSK.
- AGENTS.md law: "Never guess a design or implementation decision."

## Environment facts worth keeping

- Desktop shell: `/home/waffle/learnharness-rebuild/app/dist/LHWaffle-0.3.8-*.AppImage`,
  client mode via `~/.config/LearnHarness Waffle/main-host.json` → `http://100.124.202.57:3081`.
  The window loads the ASUS UI, so **the deploy step is what makes the fix visible**.
- The ASUS source and this repo match (`md5sum` on the drawer/reminder/tasks files).
- Tailnet host: `100.124.202.57` (`waffle-asus-tuf-gaming-f15…`), SSH as `waffle`.
- Chromium for probes: `~/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`;
  `puppeteer-core` is already in `app/node_modules`.
- The host serves `/tasks` with an SSE stream, so `goto` must use
  `waitUntil: "domcontentloaded"` (the probe already does).

## Unrelated work left open from the display-bridge session (do not start without the owner)

- Alarm **2026-11-07 06:00 MYT** is armed in WLED flash (timers 05:40 → preset 2 Sunrise,
  06:03 → preset 1 black). Independent of this laptop. Cancel by deleting the
  "6AM sunrise (WLED timer)" task on the host; the bridge clears timers within 30 s.
- The ESP32 clock is unplugged (USB-powered, off) and has no buzzer yet.
- Reminder scrolling and the clock ring still need the laptop bridge running;
  `waffle-display-bridge.service` (user unit) must be active.
