# CONDUCTOR — FINISH (Z-code edition)

> **One paste. Resumable. Parallel where the hardware allows.**
> This is the session that ends the build: it resumes the interrupted hardening segment,
> runs the tablet/mobile work beside it, deploys the merged build to the ASUS host, installs
> the models, builds the two artifacts, and walks the owner through the device acceptance.
> It stops only when the owner has to touch a phone or a key file.

**Read this whole file before the first command.** Then keep it as your plan; the boxes are
the contract.

**Prerequisite:** `ZCODE-KIT.md` has been run once (skills, Jev with its ten levels and the
bash gate, Playwright MCP, adb). If `.zcode/STATE.md` does not exist, stop and run the kit
first — this session assumes its table.

---

## 0. Where the last run stopped (verified 2026-11-02 19:5x, do not re-derive)

| Thing | State |
|---|---|
| W0–W11 | merged. Suite **3682/3682**, `tsc` 0, `eslint` 0 at `e28e307` |
| Segment 21 (W12) | **in progress** on `waffle/seg-21`, worktree `wt/21` — 21.1 drill and 21.2 docs committed (`41a5f0b`, `fe932ff`); **21.3 AppImage not built**, segment header still `in_progress` |
| Segment 27 | does not exist anywhere yet; the prompt is written (`27-device-parity.md`) |
| Segment 19 / 20 | not started; `mobile/` has 18's code, APK in `dist-mobile/` is stale (Oct 28) |
| Host | **up**, `waffle-host` active on `100.124.202.57:3081`, ERP healthy; runs the **22:00 pre-W11 build**; `waffle-ml` inactive; `needsDownload: true`; data dir 864 KB, 3 entries (drill leftovers) |
| Models | none on the host (`embed`, `whisper`, `ocr` all `missing`) |
| AppImage | `dist/LearnHarnessWaffle-0.3.8-waffle.0-x86_64.AppImage` is **Oct 30**, stale |
| Google | no service-account key known to the host; live check still blocked (Q-001) |
| Deploy path | `~/.local/share/waffle/app`, runtime `~/.local/share/waffle/runtime`, unit `~/.config/systemd/user/waffle-host.service` |
| Harness | Z-code, set up by `ZCODE-KIT.md`; **no `PreToolUse` hook is installed** in this run |

Do not trust those numbers blindly after boot — step 2 prints them again. If they differ,
the difference is the truth.

---

## 1. Capability contract (Z-code)

This prompt assumes the capabilities in `ZCODE-KIT.md`. If a tool has a different name, map
it by capability and continue — never stop because a tool is spelled differently:

| Capability | Needed for |
|---|---|
| shell with `cwd`, env, background jobs | everything |
| read / write / edit files | docs and small fixes |
| glob + grep | locating code |
| subagents with their own context, started **in parallel**, each with a `cwd` | the three tracks |
| todo list | the phase plan |
| ask-the-owner question | step 8 (install + Google key) |
| skills: the superpowers set + `waffle-conductor` | discipline and this workflow |
| MCP: `playwright` (required for the tablet), `sqlite` (optional) | tablet screenshots, DB inspection |
| **Jev**, ten levels + bash gate | every file/web fetch (docs, release pages); the gate screens shell commands |
| **adb** + `scripts/adb-doctor.sh` | phase E: install, permissions, screenshots, notification dump |

**If subagents are unavailable** (plain single-context harness): run the tracks strictly
sequentially in the order A1 → A2 → A3 → A4. The plan still works, it just takes ~2× longer.
Record that in the final report.

Put the toolchain on the PATH for every shell you open:

```bash
export PATH="$HOME/tools/node26/bin:$HOME/Android/platform-tools:$PATH"
export JAVA_HOME="$HOME/tools/jdk-21.0.13+9"
export ANDROID_HOME="$HOME/Android"
```

`node` exists **only** as `node` in `~/tools/node26/bin`; run project CLIs as
`node node_modules/...` — there is no `npx`, `tsx`, `tsc` or `eslint` on that PATH.

---

## 1a. Model routing for subagents (read before dispatching)

The owner has **GLM 5.3 Flash** quota on their membership and wants it spent first.
`ZCODE-KIT.md` §2b enabled per-subagent model selection and recorded two ids in
`.zcode/STATE.md`: `GLM_MODEL` and `DEEPSEEK_MODEL`. Use those exact strings — never a name
you remember, never a model a subagent picks for itself.

| Work | Model | Why |
|---|---|---|
| **A1** — resume 21 (run the AppImage build, tick the boxes, record it) | **GLM** | mechanical, already documented, little reasoning |
| **A2** — 27 device parity (PWA, layout, acceptance script, tests) | **DeepSeek** | new code across many files, a build, a test harness |
| **A3** — 19 Android capture (native Java, voice, share, offline) | **DeepSeek** | native + CORS + device behaviour |
| **B3** — 20 widgets/geofences (Kotlin/Gradle, permissions) | **DeepSeek** | build-config surgery |
| **F** — report and docs polish (delegated) | **GLM** | writing, no code |
| small doc-only fix, any track | **GLM** | one file, no behaviour |
| **any retry** after a failed or abandoned track | **DeepSeek** | a failure means the cheap model missed context |
| the conductor itself | leave as launched (DeepSeek) | do not switch the main session mid-run |

Rules (Z-code mechanics — see `.zcode/STATE.md`):

- The plain **`Agent` tool has no model argument**; it inherits the session model
  (`deepseek/deepseek-flash`). Per-model dispatch is the **workflow** agent call:
  `agent("<brief>", { model: model("<id>") })` — the kit's smoke test used exactly this.
- So: **A1** (GLM) is a workflow agent with `model("$GLM_MODEL")`; docs polish likewise.
  **A2/A3/B3** are plain `Agent` calls — the session is DeepSeek, so they are already
  DeepSeek, and every retry is a plain `Agent`.
- If the workflow path is unavailable, run A1 **inline** in this session (it is mechanical:
  one build and a box-tick) and record that GLM was not used for it.
- The Jev bash gate (`~/.zcode/hooks/jev-bash-gate.mjs`) judges every command outside its
  allowlist; the allowlist now covers `node`, `git`, `./gradlew`, `adb`, `ssh` to the host,
  and `rm -rf dist`. If it denies a command you need, add the narrowest prefix to
  `CONDUCTOR` in that file and record it — never empty the key or bypass the gate wholesale.
- **One** attempt on GLM per task. If it stalls, loops, or produces a diff that fails its own
  gates, re-run **that same task** on DeepSeek; do not patch around it.
- If GLM returns quota/429/insufficient-balance errors (`余额`, `额度`, error codes `1113`,
  `1305`, "quota exceeded"), mark `glm exhausted`, switch **every remaining subagent** to
  DeepSeek, and put it in the report. Do not retry GLM five times.
- Record per track: model used, attempts, and any switch. The final report has a
  "models" line.
- If `.zcode/STATE.md` has no model ids (the kit marked model selection `manual`), ask the
  owner once; until then run everything on the session model and say so in the report.

---

## 2. Boot — audit, then decide (10 min, serial)

Run this and read the output; it is the state of the world:

```bash
cd /home/waffle/learnharness-rebuild/app

echo '== app =='
git log --oneline -4
git status --porcelain | head -20
git worktree list
git branch --list 'waffle/seg-*' --format='%(refname:short) %(objectname:short)'

echo '== segments =='
for f in docs/superpowers/progress/seg/*.md; do
  printf '%-42s %s\n' "$(basename "$f")" "$(grep -m1 '^status:' "$f")"
done
ls docs/superpowers/progress/waves/ 2>/dev/null

echo '== mobile =='
git -C ../mobile log --oneline -3
git -C ../mobile status --porcelain | head -10

echo '== setup =='
test -f .env.local && echo ".env.local present" || echo ".env.local MISSING — run ZCODE-KIT.md"
{ set -a; . ./.env.local; set +a; [ -n "${JEV_API_KEY:-}" ] && echo "jev key: set" || echo "jev key: EMPTY (owner pastes it)"; }
bash scripts/adb-doctor.sh >/dev/null 2>&1; echo "adb doctor exit=$? (1 is fine until phase E)"

GLM_MODEL=$(grep -m1 '^GLM_MODEL=' .zcode/STATE.md 2>/dev/null | cut -d= -f2-)
DEEPSEEK_MODEL=$(grep -m1 '^DEEPSEEK_MODEL=' .zcode/STATE.md 2>/dev/null | cut -d= -f2-)
echo "models: glm=${GLM_MODEL:-UNSET} deepseek=${DEEPSEEK_MODEL:-UNSET}"

echo '== host =='
ssh -o ConnectTimeout=8 waffle@100.124.202.57 \
  'systemctl --user is-active waffle-host waffle-ml; free -g | head -2; curl -s -m 4 -o /dev/null -w "http=%{http_code}\n" http://127.0.0.1:3081/'
```

Decision table:

- `wt/21` exists and `waffle/seg-21` is checked out → **resume it** (A1).
- `wt/21` missing but the branch exists (~2 commits ahead of `waffle/main`) → recreate it:
  `git worktree add /home/waffle/learnharness-rebuild/wt/21 waffle/seg-21`.
- Segment 21 already says `done` → skip A1 and go straight to `finish W12` (B1).
- Branch 27 already exists → skip A2; resume `wt/27`.
- Main tree dirty with **your own** changes only → commit them first (explicit paths).
  Dirty with anything else → stop and ask; do not build on an unknown tree.
- Host unreachable → keep going on the app/mobile tracks; mark deploy blocked; the final
  report says so.

Then write the todo list, one item per phase, and start A1–A4 **in the same turn**.

---

## 3. The plan at a glance

| Phase | What | Wall clock | Runs with |
|---|---|---|---|
| A1 | resume 21: AppImage + gates (worktree `wt/21`) · **GLM** | 45–70 min | A2, A3, A4 |
| A2 | start W13 → segment 27 device parity (worktree `wt/27`) · **DeepSeek** | 60–90 min | A1, A3, A4 |
| A3 | segment 19 Android capture (in `mobile/`) · **DeepSeek** | 60–90 min | A1, A2, A4 |
| A4 | host model download (remote, network-bound) | 10–25 min | all |
| B1 | `finish W12` (merge 21, full suite) | 10 min | A2/A3 |
| B2 | `finish W13` (merge 27, full suite) | 10 min | — |
| B3 | segment 20 Android widgets (`mobile/`) · **DeepSeek** | 60–90 min | B2 |
| C | host upgrade + Arabic/Malay probe + ERP budget | 20 min | B3 |
| D | APK + AppImage artifacts, hashes | 15 min | — |
| E | owner acceptance: install, pair, matrix | owner's pace | — |
| F | close: docs, roll-up, report, final gates | 20 min | — |

**Hardware ceiling (checked 2026-11-02 20:4x: 7 GB total, ~2 GB available).** Run **two
tracks at a time**, not three: A1 + A3 first (build + mobile), then A2 as soon as A1's
worktree says `done` or `free -g` shows ≥ 3 GB available. Gradle must be started as
`./gradlew … --no-daemon -Dorg.gradle.jvmargs=-Xmx1536m`. If `free -g` shows < 0.7 GB
available, sleep 60 s and re-check before starting anything new — swap turns a 20-minute
build into an hour. A4 is remote and costs no local RAM; start it anyway.

---

## 4. Phase A — three tracks at once

Start **A1 and A3** in the same turn, as independent subagents (or background jobs), plus A4
(remote). A2 starts when A1 is done, or earlier only if `free -g` shows ≥ 3 GB available.
Each gets its worktree as `cwd`, the **file content** of its prompt, and its dispatch from
§1a (A1 → workflow agent on `$GLM_MODEL`; A2/A3 → plain `Agent`, session DeepSeek).

### A1 — resume segment 21

- `cwd`: `/home/waffle/learnharness-rebuild/wt/21`
- prompt: `app/docs/superpowers/prompts/21-hardening.md`
- model: **`$GLM_MODEL`** through the workflow agent call (§1a)
- Tell it: *"You are resuming an interrupted segment. 21.1 and 21.2 are committed
  (`41a5f0b`, `fe932ff`); verify the checklist in your segment file, do not redo them. Your
  remaining work is 21.3 — the AppImage — then the segment header and gates. The host is NOT
  upgraded; do not touch it, the conductor deploys in phase C."*
- The AppImage command is in 21.3. It is `rm -rf dist .next/standalone &&` + the Next build +
  `smoke-provider-runtime` + `build-server` + `smoke-server` + electron-builder. Expect ~7
  minutes. **Do not run it twice.**
- It must finish with: `status: done`, commits listed, gates recorded, AppImage size/date in
  the segment file, and a clean `git status` in the worktree.

### A2 — start W13 (segment 27)

```bash
cd /home/waffle/learnharness-rebuild/app
node docs/superpowers/prompts/_wave.mjs start W13
```

That creates `wt/27` on `waffle/seg-27` and prints the prompt path. Start one subagent:

- `cwd`: `/home/waffle/learnharness-rebuild/wt/27`
- prompt: `app/docs/superpowers/prompts/27-device-parity.md` (generated from `_bodies/`)
- model: **plain `Agent`** — the session is DeepSeek; this is a big task, so no GLM here

If `start` complains that the main tree is dirty, a previous step left something behind —
inspect, commit only your own docs, and retry. Never `git add -A`.

### A3 — segment 19, in the mobile repo

- `cwd`: `/home/waffle/learnharness-rebuild/mobile`
- prompt: `app/docs/superpowers/prompts/19-android-capture.md`
- model: **plain `Agent`** (session = DeepSeek)

Mobile is a **separate repo** and commits to its `main`; it shares no file with the app
worktrees, which is why it can run beside them. Tell it:

- `git status` shows `node_modules` churn from a previous `npm install` — **never add
  `node_modules`**; `git add` only `android/`, `www/`, `tests/`, `README.md`.
- Build with `JAVA_HOME=/home/waffle/tools/jdk-21.0.13+9` and `./gradlew … --no-daemon
  -Dorg.gradle.jvmargs=-Xmx1536m`; an `assembleDebug` is enough to prove it compiles, the
  signed release APK is built in phase D.
- If it needs the host to test a real upload, use the host's API through the tailnet; never
  point it at the live data directory from the laptop.

### A4 — host model download (remote, no local RAM)

Run this **once**, in the background, right after A1–A3 are launched. It touches only
`~/.config/LearnHarness Waffle/data/models` on the host and never the ERP.

```bash
HOST=waffle@100.124.202.57
ssh -o ConnectTimeout=8 "$HOST" '
  S=$(grep -m1 "^LH_DESKTOP_API_SECRET=" ~/.config/waffle/waffle-host.env | cut -d= -f2-)
  curl -s -m 900 -X POST -H "x-learnharness-desktop: $S" \
    http://127.0.0.1:3081/api/waffle/ml/provision
' > /tmp/waffle-provision.json 2>/tmp/waffle-provision.err; echo "exit=$?"
cat /tmp/waffle-provision.json
```

- Success: JSON with `"needsDownload": false` and non-empty `models`; ~300–450 MB total
  (`multilingual-e5-small`, `whisper-base`, tesseract `eng/ara/msa`).
- If the route 404s, the deployed build predates segment 08 → note it and continue; phase C's
  upgrade ships the route.
- If it 500s, read `/tmp/waffle-provision.err`; a network error is retryable, a packaging
  error is not — the upgrade in C will fix the latter.
- Verify the ERP was untouched: `ssh … 'free -m | head -2; docker stats --no-stream --format
  "{{.Name}} {{.MemUsage}}" erp-db'`.

Poll it at most every 60 s. Do not block the other tracks on it.

---

## 5. Phase B — close the tracks, one merge at a time

### B1 — finish W12 (only when `wt/21` says `status: done`)

```bash
cd /home/waffle/learnharness-rebuild/app
node docs/superpowers/prompts/_wave.mjs finish W12
```

It merges `waffle/seg-21` into `waffle/main`, appends deviations #39–44 to `docs/waffle.md`,
regenerates the roll-up, runs `tsc` + `eslint` + the **full suite** (3682 + 27's tests are not
in yet, so expect ≈3682), commits the docs, removes `wt/21`. Red gates stop it: fix on
`waffle/main` in a small commit, re-run `finish W12`. Do **not** hand-resolve a conflict.

### B2 — finish W13 (when `wt/27` says `done`)

```bash
node docs/superpowers/prompts/_wave.mjs finish W13
```

Same protocol. If W13 merged before W12, that is fine — order does not matter for disjoint
files. **Never run two `finish` commands at once** (both write the roll-up and run the suite).

After B2, `waffle/main` is the finished app. Record `git log --oneline -5` and the suite
counts; they go in the final report.

### B3 — segment 20 (mobile, after 19)

Only start it when 19 is `done` and committed. Same `cwd`, same prompt file, plain `Agent`
(session = DeepSeek):
`app/docs/superpowers/prompts/20-android-widgets.md`.

- It may touch `mobile/README.md` now (18 deferred it).
- Kotlin/Glance is allowed; the prompt says fall back to a Java `AppWidgetProvider` if the
  Gradle change fights the project. A working widget beats a fashionable one.
- It must record the geofence battery caveat for OriginOS honestly — a false negative is
  acceptable, a silent failure is not.

---

## 6. Phase C — deploy and prove it on the host

Run **after 21 is merged** (so the host gets the final app) and preferably after A4's models
land. Serial; this is the only phase that touches the owner's live host.

```bash
cd /home/waffle/learnharness-rebuild/app
git log -1 --oneline                     # must be the W13/W12 merge
node scripts/host/upgrade.mjs --dry-run  # read the steps first
node scripts/host/upgrade.mjs            # build, rsync, restart, health-check
```

`upgrade.mjs` builds on **this laptop** and ships the payload. It is the only thing allowed
to stop/restart `waffle-host`; run it alone, never beside another build, and say so in the
report when it restarts the service.

Then prove, with the host secret read from the host env (never printed):

```bash
HOST=waffle@100.124.202.57
ssh "$HOST" 'S=$(grep -m1 "^LH_DESKTOP_API_SECRET=" ~/.config/waffle/waffle-host.env | cut -d= -f2-); \
  echo "--status--"; curl -s -H "x-learnharness-desktop: $S" http://127.0.0.1:3081/api/waffle/ml/status; \
  echo; echo "--reindex--"; curl -s -X POST -H "x-learnharness-desktop: $S" http://127.0.0.1:3081/api/waffle/ml/reindex; \
  echo; echo "--keyword-ar--"; curl -s -G -H "x-learnharness-desktop: $S" --data-urlencode "q=كتاب" http://127.0.0.1:3081/api/waffle/search; \
  echo; echo "--keyword-ms--"; curl -s -G -H "x-learnharness-desktop: $S" --data-urlencode "q=membaca" http://127.0.0.1:3081/api/waffle/search'
```

The **real** language probe (do this, not just the query):

1. Create an entry through the API whose title is `كِتَابٌ` (with harakat) and another
   `membaca buku teks`.
2. Wait for the reindex (or call it), then search `كتاب` **without** harakat → must return
   the first entry; search `membaca` → must return the second.
3. Search with `mode=meaning` → must return hits with `semanticAvailable: true` **only after
   the models are present**; if models are still missing, it must return an honest
   `semanticAvailable: false`, not throw.
4. Record the entry ids in the report; do not delete the owner's data. If you created
   probes on the live host, say so with their ids.

Also check the budget promise:

```bash
ssh "$HOST" 'free -m | head -2; uptime; ps -o pid,rss,pcpu,comm -p $(pgrep -f "next-server|server.js" | head -1); \
  docker stats --no-stream --format "{{.Name}} {{.MemUsage}} {{.CPUPerc}}" erp-db'
```

The host must stay under ~1.5 GB RSS for the app + worker and the ERP must stay around
110–130 MB. If the app crosses 2 GB or load > 2, stop the worker (`waffle-ml`), note it, and
continue — the ERP has priority.

---

## 7. Phase D — artifacts (both, with hashes)

**APK** (after 19 and 20 are merged in `mobile/`):

```bash
cd /home/waffle/learnharness-rebuild/mobile/android
JAVA_HOME=/home/waffle/tools/jdk-21.0.13+9 ANDROID_HOME=/home/waffle/Android \
  ./gradlew assembleRelease --no-daemon -Dorg.gradle.jvmargs=-Xmx1536m
cp app/build/outputs/apk/release/app-release.apk \
   /home/waffle/learnharness-rebuild/dist-mobile/LearnHarnessWaffle-0.3.8-waffle.0-android.apk
sha256sum /home/waffle/learnharness-rebuild/dist-mobile/*.apk
```

Verify before copying: the APK contains `Alarms`, `BootReceiver`, the share intent filter and
the widget receiver. `unzip -l` is enough; `apkanalyzer manifest print` if available.

**AppImage** is built by 21.3 in A1. Confirm it exists, is newer than today's merge, extracts
(`--appimage-extract`), and record size + sha256. If 21.3 failed, build it now with the same
command in `app/` (not in the worktree).

**Tablet path:** the same APK installs on the S9 Ultra (`adb install` or a file share). The
web install is the PWA from 27.2. Record which one the owner used in step E.

---

## 8. Phase E — the owner's hands (stop and ask)

Everything before this is code and can be automated. This phase cannot.

1. **Ask the owner**, in one message, with the exact links/paths:
   - install `dist-mobile/*.apk` on the **phone** (Vivo X200 Pro) and on the **tablet**
     (S9 Ultra), or on the tablet use Chrome → the host URL → ⋮ → "Install app";
   - open the host URL on the **laptop** (or the AppImage);
   - grant notification + exact-alarm (+ location if they want geofences) on the phone.
2. Read the pairing URL/token from the host's own settings API (loopback only) and paste it
   for them; never print the host env file.

```bash
ssh waffle@100.124.202.57 'S=$(grep -m1 "^LH_DESKTOP_API_SECRET=" ~/.config/waffle/waffle-host.env | cut -d= -f2-); \
  curl -s -H "x-learnharness-desktop: $S" http://127.0.0.1:3081/api/remote-access' \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log("pairingToken:",j.pairingToken);console.log("devices:",j.devices.map(d=>d.name+" "+d.lastSeenAt).join(" | ")||"none")})'
```

3. When they say the devices are paired, **if a cable is attached** run the doctor and then
   the acceptance script with `--adb` (it installs the APK, grants the permissions, launches,
   screenshots, and dumps the notification):

```bash
cd /home/waffle/learnharness-rebuild/app
bash scripts/adb-doctor.sh                      # must exit 0 and print the model
adb devices -l                                  # serial for the next command
```

4. Run the acceptance script (27.4) against the **host listener**. Add `--adb <serial>` when
   a device is connected, and `--write-probe` when you want it to arm a reminder and prove the
   notification actually posted (the probe creates one entry, task and reminder; it prints the
   ids to clean up later):

```bash
cd /home/waffle/learnharness-rebuild/app
export LH_DESKTOP_API_SECRET="$(ssh waffle@100.124.202.57 'grep -m1 "^LH_DESKTOP_API_SECRET=" ~/.config/waffle/waffle-host.env | cut -d= -f2-')"
node scripts/device-acceptance.mjs --base http://100.124.202.57:3081 --read-only
# then, with a device on the cable:
node scripts/device-acceptance.mjs --base http://100.124.202.57:3081 --write-probe --adb "$(adb devices | awk 'NR==2{print $1}')"
```

5. Fill `docs/device-acceptance.md`'s manual table **with the owner**, not for them:
   - phone: a reminder rings at the minute; Complete/Snooze actions work; share sheet;
     voice note transcribes; widget tap; geofence (or the honest failure).
   - tablet: rotation, install banner gone, capture with the keyboard open.
   - laptop: AppImage opens the same library, no second writer.
6. **Google:** ask whether the service-account key exists. If it does:
   `POST /api/waffle/calendar` with `{keyPath}` on the host (loopback), then create a task
   with a due date and verify one event appears and a remote edit comes back on the next
   poll. If it does not, leave Q-001 blocked and say so in the report — do not fake it.
7. Any defect found here is fixed **before** phase F: reopen the owning segment (new prompt
   in its worktree), fix, re-run its gates, re-merge. Small doc-only fixes may be made
   directly on `waffle/main` with a clear commit message.

---

## 9. Phase F — close

1. Update `docs/superpowers/progress/waffle-core-progress.md`: status, waves, decisions,
   blockers, environment facts, handoff notes. The AUTO table is regenerated by `finish`;
   everything else is yours.
2. Rewrite the end of `HANDOFF.md` (current state, open threads, known issues) — the owner
   reads that file first.
3. Append any deviation the run took to `docs/waffle.md` via a `WAVE:DEVIATION` block in the
   owning segment file (never edit `docs/waffle.md` by hand if a wave is still open).
4. Write `docs/superpowers/progress/FINISH-REPORT.md`:
   - what is proven, with the command and the number;
   - what is deferred, with the reason and the exact resume step (Android acceptance, Google
     key, owner's real LQAD PDF / Malay slides);
   - device table: phone / tablet / laptop — installed, paired, last seen;
   - timings, host RSS, suite counts, artifact hashes;
   - the **models** line: per track A1/A2/A3/B3, which model ran, attempts, and any switch
     to DeepSeek (with the reason: quota, failure, or ownership call).
5. Final gates **once** on `waffle/main`:
   `node node_modules/typescript/bin/tsc --noEmit` →
   `node node_modules/eslint/bin/eslint.js .` →
   `NODE_ENV=test node node_modules/tsx/dist/cli.mjs --test tests/*.test.ts tests/*.test.tsx`
   and the mobile suite `cd ../mobile && node --test tests`.
6. Commit with explicit paths. Nothing else may be uncommitted when you stop.

---

## 10. Failure and stop rules

- **A track fails twice** → park it (`status: blocked` + the question in its segment file),
  keep the other tracks running, and finish the rest. Report it; never mark it done.
- **A gate is red after a merge** → the merge commit stays; fix forward in a small commit on
  `waffle/main`, re-run the gate, and note it. Never revert someone else's merge blindly.
- **The host is down** → skip C and D's deploy checks; still build the artifacts; the report
  says "deploy pending".
- **The owner does not answer** → finish F with the acceptance table marked pending, and list
  the exact next actions.
- **RAM pressure** → one track at a time; kill a Gradle daemon (`./gradlew --stop`) before
  starting an app build.
- **Never** print `auth.json`, `chatgpt-credentials.json`, `waffle-host.env`, a
  service-account key, or `keystore.properties`. Existence checks only.
- **Never** point `LH_DATA_DIR` at `~/.config/LearnHarness Waffle/data`. Tests and drills use
  `LH_DATA_DIR=$(mktemp -d)`.
- **Never** run `next dev` in this session: it rewrites `next-env.d.ts` and `.next` under the
  builds, which is exactly what the compiler and the AppImage build read.
- **Jev judges; it does not fetch.** Fetch with `WebFetch` (then Playwright if that fails),
  screen untrusted text with `jev_screen`, and never `curl` a documentation page directly.
  There is no level to escalate; if a fetch fails, record the URL and the failure.
- **Never** claim a green suite you did not see. Paste the last 20 lines of the real output.

---

## 11. Definition of done

- [ ] `waffle/main` contains 21 and 27; `mobile/main` contains 19 and 20; both suites green.
- [ ] Host runs the merged build; `/api/waffle/ml/status` shows models present; reindex done.
- [ ] Arabic probe (`كِتَابٌ` found by `كتاب`) and Malay probe both pass **on the host**.
- [ ] AppImage rebuilt today; APK rebuilt and contains alarms + share + widget.
- [ ] Phone, tablet and laptop each paired and seen in the device ledger (or the report says
      exactly which one is pending and why).
- [ ] `FINISH-REPORT.md`, `HANDOFF.md`, roll-up, `docs/device-acceptance.md` updated.
- [ ] Every deferred item has a one-line resume command.
