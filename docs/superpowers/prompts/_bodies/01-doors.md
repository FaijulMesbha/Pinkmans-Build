---
# SEGMENT 01 — Doors: the listener forwards the host's secret

**Prompt id:** `01-doors` · **Depends on:** nothing · **Unblocks:** every remote feature
**Estimated work:** ~20k tokens · **Plan:** "Segment 01"

## Why this is first

`proxy.ts` requires `x-learnharness-desktop` on **every** `/api/*` request. The M3 remote
listener deliberately strips that header while proxying. In a packaged build this means
every API call from a paired device returns 403 — including `POST /api/pair`, so a device
cannot even pair. I verified this against the real packaged server:

```
GET /api/graph (no header, forwarded)  -> 403 {"error":"Desktop API access requires the trusted LearnHarness window."}
GET /api/graph (with the secret)       -> 200
```

Until this is fixed, nothing else in this project can be used from the phone or tablet.
It is one behaviour change, three tests, and one deviation-doc row.

## Your tasks (from the plan)

### Task 01.1 — inject the host secret on every forwarded request

**Modify:** `src/server/remote-access.ts` (the `proxy(req, res)` function, near the header
rewrite at roughly line 551). `tests/remote-access-proxy.test.ts`.

The function currently does:

```ts
const headers = { ...req.headers };
delete headers["x-learnharness-desktop"];
```

After the delete, and **before** the `http.request(...)` call, add the host secret:

```ts
const secret = process.env.LH_DESKTOP_API_SECRET;
if (secret && secret.length >= 64) headers["x-learnharness-desktop"] = secret;
```

Rules:
- Read `process.env` **at call time**, not at module load. The test sets the env in
  `before()` after the module is imported.
- Do **not** branch on the path. `/api/pair` is forwarded too, and its route enforces the
  pairing token; every other path is authenticated by the listener before this point.
- Never let a client-supplied value through: the `delete` must happen first.

### Tests (all three in `tests/remote-access-proxy.test.ts`)

1. authenticated traffic — request `/api/graph` with the paired device cookie; the stub
   upstream saw `x-learnharness-desktop` exactly equal to the secret.
2. the pairing door — `POST /api/pair` with a valid pairing token, unauthenticated; the
   stub saw the header too.
3. a forged header — send `x-learnharness-desktop: forged` with a valid cookie; the stub
   saw the host's secret, never `forged`.

Set `process.env.LH_DESKTOP_API_SECRET = "s".repeat(64)` in `before` and delete it in
`after`, so the rest of the file is unaffected. The suite already boots the real listener
and a stub upstream on loopback; use its `lastSeen` capture.

### Task 01.2 — record the door model

**Modify:** `docs/waffle.md` — append a row **#16** to the deviations table:

> **The remote listener forwards the host's desktop capability secret** (after device-token
> or pairing-token authentication; inbound values are always stripped). Reasoning:
> `proxy.ts` gates every `/api/*` route, and M3 stripped the header, so packaged remote
> traffic 403'd — including `/api/pair`, which made pairing impossible. A browser now
> reaches Next only through the listener; the Electron window remains the only unpaired
> door and cannot leave the host.

Match the table's existing voice (a short "Decision", a "Reasoning", a "When" cell).

## Files you may touch

- `src/server/remote-access.ts` — only the `proxy()` function.
- `tests/remote-access-proxy.test.ts`.
- `docs/waffle.md`.

Nothing else. Do not touch `proxy.ts`, `desktop-access.ts`, or the settings UI.

## Pitfalls

- **Do not** add an exemption in `proxy.ts` for `x-lh-forwarded`. That would make any local
  process able to call the API and it would break the "one door" model in the design. The
  listener is the trusted proxy; it holds the secret.
- The existing proxy test asserts the secret is **stripped** from what the upstream sees
  ("the desktop secret never crosses"). That assertion becomes wrong: update it to assert
  the host's secret replaces the forged one. Read the whole test file before editing so
  you do not contradict another case.
- Keep the header rewrite in the same order: strip, then forwarded headers, then the
  secret, then `host`.
- The listener must keep working when the env var is absent (dev/headless): no header, no
  throw.

## Acceptance

- `NODE_ENV=test node node_modules/tsx/dist/cli.mjs --test tests/remote-access-proxy.test.ts`
  passes, including the three new cases.
- tsc, eslint, and the full suite are green.
- The progress report says the listener forwards the secret and cites the test names.

Do not deploy anything, do not start the app, do not touch the host machine.
