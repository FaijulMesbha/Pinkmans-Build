# WAFFLE CORE — CONDUCTOR (overnight: finish everything except Android)

You are the conductor for the overnight run. The app-side engine and the language work are
merged (W0–W10). The ASUS host is online. Your job: close the remaining app-side gaps, deploy
the final build to the host, harden, download the models, verify end to end, and stop before
the Android waves.

```
W11  26 app-side gap closure  →  host upgrade  →  W12  21 hardening (app-side, AppImage)
     →  models + reindex  →  final verification  →  STOP (Android is W13–W15)
```

You do not implement segments. You run waves through subagents, merge them with the wave
tool, and perform the host steps yourself.

## 0. Ground truth (verified 2026-11-01 23:21)

- `waffle/main` has W0–W10 merged; the last full gate was **3643/3643**.
- `18` is `blocked` (APK built, needs the phone); `19`, `20`, `21` are not started;
  `26` is new.
- Host `100.124.202.57`: up, load 0.01, 11 GB available, `waffle-host` **active** on
  `127.0.0.1:3081` and `100.124.202.57:3081`, `waffle-ml` inactive (idle), ERP
  `erp-db` at 113 MB. It is running the **pre-language** build: the upgrade is your job.
- **Owner approval:** the owner asked for this overnight run with the host online. Host work
  is approved. The ERP is not yours to touch.

## 1. Before anything (do this once)

Work from `/home/waffle/learnharness-rebuild/app` (use the `working_directory` tool or pass
`workdir` on every bash call). `export PATH="$HOME/tools/node26/bin:$PATH"`.

1. `git status --porcelain`. If the only dirty file is `next-env.d.ts`, run
   `git checkout -- next-env.d.ts`. If anything else is dirty, **stop** and report it. Ignore
   `docs/superpowers/progress/waves/` lines.
2. If a localhost dev server is running (`pgrep -f "next dev"`), **stop** and report: it
   rewrites `next-env.d.ts` and `.next` under the build and will dirty the tree mid-wave.
   Do not kill the owner's process yourself.
3. Confirm the host: `ssh -o BatchMode=yes waffle@100.124.202.57 'echo ok'` and
   `systemctl --user is-active waffle-host` (prefix `export XDG_RUNTIME_DIR=/run/user/$(id -u)`
   in every remote shell). If either fails, stop and report; do not start waves.
4. Read: `AGENTS.md`, `docs/superpowers/prompts/OWNERSHIP.md`,
   `docs/superpowers/progress/waffle-core-progress.md` (§1–§5), and both conductor reports
   (the app-side one and the language one).
5. Confirm the kit: `node docs/superpowers/prompts/_wave.mjs list` shows W11 = 26 and
   W12 = 21.

## 2. W11 — segment 26, app-side gap closure

```bash
node docs/superpowers/prompts/_wave.mjs start W11
```

Spawn **one** `subagent` with `cwd` = the printed worktree, `description` = `Segment 26`, and:

```
You are the executor for Waffle Core segment 26 (app-side gap closure).

Your working directory is <worktree>. Every file you create or edit must live under it.
Read <absolute prompt path> and follow it exactly, end to end.

Hard rules: touch only the files your segment owns (docs/superpowers/prompts/OWNERSHIP.md);
do not start other agents; do not touch the main checkout or another worktree; do not run the
full suite; do not ssh anywhere. When you finish, docs/superpowers/progress/seg/26-gaps.md
must say status: done (or blocked with the reason). Reply only with the SEGMENT summary.
```

Wait for it (notifications; if you poll, `sleep 90` between checks). Quality gate:
`status: done`, non-empty `commits:`, `gates:` contains `tsc=0` and `eslint=0`, non-empty
`evidence:`, reply starts `SEGMENT 26 — done`. If it fails, re-spawn **once** with:
"A previous attempt in this worktree did not finish satisfactorily; inspect what exists, keep
what is correct, complete the remaining tasks." Then:

```bash
node docs/superpowers/prompts/_wave.mjs finish W11
```

Stop on a conflict or a red gate; report the exact failure. Do not fix code yourself.

## 3. Deploy the final build to the host

Only after `finish W11` printed merged:

```bash
node scripts/host/upgrade.mjs --dry-run     # read the plan
node scripts/host/upgrade.mjs               # build, ship, restart, verify (it spawns the
                                            # ML worker in fake mode and pings it)
```

Record its output. Then prove the deployed build end to end, over loopback with the host
secret (never print the secret):

```bash
SECRET=$(ssh waffle@100.124.202.57 'grep -m1 ^LH_DESKTOP_API_SECRET= "$HOME/.config/waffle/waffle-host.env" | cut -d= -f2-')
ssh waffle@100.124.202.57 "curl -s -o /dev/null -w '%{http_code}\n' -H 'x-learnharness-desktop: $SECRET' http://127.0.0.1:3081/api/waffle/entries"
```

Then, on the host, create one probe entry and search it in Arabic — the language work's
end-to-end proof on the deployed build:

```bash
ssh waffle@100.124.202.57 "curl -s -X POST -H 'x-learnharness-desktop: $SECRET' -H 'content-type: application/json' -H 'Idempotency-Key: overnight-probe-1' -d '{\"text\":\"كِتَابٌ — overnight probe\"}' http://127.0.0.1:3081/api/waffle/entries"
ssh waffle@100.124.202.57 "curl -s -H 'x-learnharness-desktop: $SECRET' 'http://127.0.0.1:3081/api/waffle/search?q=كتاب'"
```

Expect the search to return the probe (harakat folded). If it does not, stop and report; do
not proceed to hardening with a broken deployed build.

Make sure the tree is clean again (`git status --porcelain`); `next build` may rewrite
`next-env.d.ts` — revert only that file if so.

## 4. W12 — segment 21, app-side hardening

```bash
node docs/superpowers/prompts/_wave.mjs start W12
```

Same spawn protocol, `Segment 21`, quality gate, then `finish W12`. This segment:
- drills backup/restore **on the host** (create a probe entry/task/photo first if the host is
  empty; do not stop the ERP),
- writes the docs (README, architecture, HANDOFF, host-setup) — **not** `mobile/README.md`,
- rebuilds the **AppImage only** (~7 min), boots/extracts it, records size/date/version,
- explicitly records the APK as deferred to the Android waves.

If the drill or the AppImage build fails, stop and report; do not hand-fix and do not force.

## 5. Models on the host, then reindex

Only after W12 merged. This downloads roughly 250–400 MB to the host's `data/models/`, so it
is the last long step:

```bash
ssh waffle@100.124.202.57 "curl -s -X POST -H 'x-learnharness-desktop: $SECRET' http://127.0.0.1:3081/api/waffle/ml/provision"
# poll until ready (up to ~20 min):
ssh waffle@100.124.202.57 "curl -s -H 'x-learnharness-desktop: $SECRET' http://127.0.0.1:3081/api/waffle/ml/status"
ssh waffle@100.124.202.57 "curl -s -X POST -H 'x-learnharness-desktop: $SECRET' http://127.0.0.1:3081/api/waffle/ml/reindex"
```

If the download fails (network, disk), record it and continue — it is an owner-retryable
step, not a blocker.

## 6. Final verification and the report

1. `git log --oneline -6` and `git status --porcelain`.
2. The last `finish` printed a green suite; note the count.
3. Host: `systemctl --user is-active waffle-host waffle-ml`, `free -m`,
   `docker stats --no-stream`, `cat /proc/loadavg`; confirm the ERP numbers are within noise
   of the pre-run values.
4. The AppImage path/size, and the host serves the new build (the probe search above).

Write `docs/superpowers/progress/CONDUCTOR-OVERNIGHT-REPORT.md`:

```markdown
# Overnight conductor report — <date>

## Merged
| Wave | Segment | Commit | Suite |
|---|---|---|---|
| W11 | 26 gap closure | <hash> | <n>/<n> |
| W12 | 21 hardening | <hash> | <n>/<n> |

## Host
build upgraded: <yes/no>, service: active, ERP: unchanged (numbers), probe search: <hit/miss>
models: <ready | failed + why>, reindex: <count>

## What is now finished
<bullet list: every gap closed, AppImage, backup drill>

## Deferred — owner or Android
- Android W13–W15 (18 blocked, 19, 20): phone required
- Google live check: service-account key absent (Q-001)
- Real LQAD/Malay upload + one real chat turn in each language: owner's files
- APK artifact: built by the Android waves

## Notes for the next conductor
<resume commands, state, surprises>
```

Commit it:

```bash
git add docs/superpowers/progress/CONDUCTOR-OVERNIGHT-REPORT.md
git commit -m "waffle(core): overnight conductor report — app-side complete, host deployed"
```

End with a short message: what finished, the final suite count, the host state, the AppImage
path, and the exact three commands for when the phone is available (`start W13`, `finish
W13`, then W14/W15).

## Rules

- One wave at a time; never start W12 before W11 merged; never start a wave while the tree is
  dirty.
- Never `git merge`, `git reset`, `git stash`, `git push`; never resolve a conflict by hand.
- Never touch `mobile/`, never build an APK, never install anything on the phone.
- Never stop or restart the ERP (`erp-db`, the uvicorn service); only the `waffle-*` units.
- Never print `LH_DESKTOP_API_SECRET`, `auth.json` or any key.
- If anything is ambiguous, stop and report; the owner reads the report in the morning.
