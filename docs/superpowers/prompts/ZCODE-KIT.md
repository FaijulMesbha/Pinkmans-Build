# ZCODE SETUP — run this as a prompt

> **Already run on this machine (2026-11-02).** The discovered facts are in
> `.zcode/STATE.md` and `.zcode/JEV.md`; **where they disagree with this file, they win.**
> Known corrections: Jev is the TypeSafe MCP (12 tools, no levels — "ten levels" is a
> curriculum repo); `graphify` does not exist on npm or in the DSH packs; the kit's sqlite
> and fetch packages 404 (use `mcp-server-sqlite`; `WebFetch`/Playwright cover fetch); the
> plain `Agent` tool has no model argument — per-model dispatch uses the workflow
> `agent(…, { model })` path.
>
> **Paste this whole file into one Z-code session, in
> `/home/waffle/learnharness-rebuild/app`.**
> You are the setup agent. Do the work; do not describe it. Every step has a check you must
> run and a line you must record. If something cannot be installed, mark it `manual`, say
> exactly what the owner must click or paste, and continue — never pretend it worked.

**Outcome you are producing**

| The conductor will assume… | Because you verified it |
|---|---|
| the superpowers skills are present | §2 |
| a subagent can be pinned to **GLM 5.3 Flash**, and to DeepSeek for the big tracks | §2b |
| `ponytail`, `caveman`, `graphify` are present | §2 |
| Jev is installed with all ten levels, the bash gate is on, and `JEV_API_KEY` is read from `.env.local` | §3 |
| Playwright MCP can drive a 2960×1848 viewport | §4 |
| `adb` can see the owner's phone/tablet when it is plugged in | §5 |
| `scripts/adb-doctor.sh` explains any USB problem | §5 |
| `.env.local` and `.zcode/` are in place and gitignored | §6 |
| a single table says what is ready and what is manual | §7 |

Do **not** install a `PreToolUse` hook in this run. Do not install a filesystem MCP, a GitHub
MCP, or a memory plugin.

---

## 0. Ground rules for this session

```bash
cd /home/waffle/learnharness-rebuild/app
export PATH="$HOME/tools/node26/bin:$HOME/Android/platform-tools:$PATH"
```

- Never print a credential. `JEV_API_KEY` is read from `.env.local`; echo only whether it is
  empty (`[ -n "$JEV_API_KEY" ] && echo set || echo empty`).
- Never write to `~/.config/LearnHarness` or `~/.config/LearnHarness Waffle/data`.
- Commit only what this session creates, with explicit paths.
- Ask the owner only for: a `sudo` password, a registry name that does not exist, a tap on
  the phone (USB debugging authorization), or the Jev key.
- If a command's exact name is unknown, discover it (`zcode --help`, `zcode plugin --help`,
  the config directory) instead of inventing one. Record what you used.

---

## 1. Discover the harness (5 min, do this first)

```bash
zcode --version 2>&1 || command -v zcode || ls ~/.local/bin | grep -i zcode
zcode --help 2>&1 | head -60
for d in ~/.config/zcode ~/.zcode ./.zcode; do echo "== $d"; ls -la "$d" 2>/dev/null | head; done
```

Record in `.zcode/STATE.md` (create it):

- the version string and the config directory Z-code actually reads;
- **the exact commands** for: list plugins, search, install, list skills, list MCP servers —
  export them for the rest of this session, e.g.
  `SKILLS_CMD="zcode skill list"` and `MCP_CMD="zcode mcp list"` (discovered, not guessed);
- the hook field name (you will not use it, but write it down);
- whether the session has parallel subagents and background jobs;
- the command that lists models and the command that sets a subagent's model (you need both
  in §2b).

From here on, `$SKILLS_CMD` and `$MCP_CMD` mean those commands.

Everything below uses those discovered commands. If Z-code has no plugin registry, use its
skill-folder mechanism and copy the skill content into the folder it documents.

---

## 2. Install the five capability packs

Install, in this order, and verify each with a real invocation (not just "listed"):

| Pack | What it gives the conductor | Verify by |
|---|---|---|
| **superpowers** | `using-git-worktrees`, `dispatching-parallel-agents`, `executing-plans`, `test-driven-development`, `verification-before-completion`, `systematic-debugging` | each skill is listed; the worktree skill mentions `git worktree` |
| **ponytail** | the smallest-change discipline for phase D fixes | level command responds (`/ponytail lite` or the documented equivalent) |
| **caveman** | compressed commits/reports; caveman-commit for the repo's `waffle(core): …` style | `/caveman-help` (or the documented help) prints the mode list |
| **graphify** | repo graph/exploration for the conductor's "find where X lives" steps | an index/status command completes and reports a graph or cache path |
| **jev** | file fetching with ten levels + the bash gate | §3 |

Procedure per pack:

```text
1. is it already installed?  → use the list command; if yes, record the version
2. search the registry       → `<zcode> plugin search <name>` (or the discovered equivalent)
3. install                   → `<zcode> plugin install <name>` (or the documented path)
4. verify                    → the "Verify by" column; paste the output line into STATE.md
5. not found?                → try the skill-folder copy; if still missing, mark `manual`
                               with the exact install line for the owner
```

**Do not** install a second copy of a pack that is already present. Do not change the
`waffle(core):` commit convention to caveman's default — caveman is for *compressing* the
message, the prefix stays.

---

## 2b. Subagent model routing — GLM 5.3 Flash first

The owner has GLM 5.3 Flash quota and wants it spent on subagents; the big coding tracks go
to DeepSeek. Your job is to make **per-subagent model selection work** and to record the two
exact model ids — the conductor passes them explicitly and must not guess.

1. **Enable model selection for subagents** in Z-code's settings (the DSH equivalent is
   Settings → Subagents → Model selection → "Allow agents to choose models for Subagents").
   If Z-code uses a config key, find it in its docs/config and set it. Record the setting.
2. **Discover the ids**, do not invent them:

```bash
<models command> 2>&1 | head -60        # discover in §1
```

   Find the entry that is **GLM 5.3 Flash** and the one that is **DeepSeek** (usually
   `deepseek-flash`/`deepseek-chat`). If several GLM entries match, ask the owner which one
   is the membership's Flash quota; do not pick the most expensive.
3. **Smoke-test both**, with a one-line subagent prompt (`Reply with the single word OK.`):

```text
spawn(model: "<glm-id>")      → expect OK
spawn(model: "<deepseek-id>") → expect OK
```

   A model that 4xx's here will 4xx at 3 a.m.; fix it now or record `manual`.
4. **Record** in `.zcode/STATE.md` and export for this session:

```bash
GLM_MODEL="<exact id>"
DEEPSEEK_MODEL="<exact id>"
```

   Add a line to `STATE.md`: `subagent model selection: on|off`, `GLM_MODEL=…`,
   `DEEPSEEK_MODEL=…`, and the date of the smoke test.
5. If per-subagent selection cannot be enabled, record `manual` with the exact setting the
   owner must flip, and tell them: **the conductor will then run every subagent on the
   session model, so the GLM quota will not be used.** Do not pretend otherwise.

---

## 3. Jev — ten levels, the bash gate, and the key

This is the part the owner cares about most. Do it even if the other packs are `manual`.

### 3.1 Install and enable all ten levels

1. Install Jev with the procedure in §2.
2. Read its documentation (`jev --help`, `jev levels`, its plugin page, or its config file)
   and record **the actual level names/numbers** — do not assume what level 10 means.
3. Enable **all ten levels**. If the config takes a count, set `JEV_LEVELS=10`; if each level
   has a toggle, turn every one on; if levels are per-command flags, record the flag.
4. Write `.zcode/JEV.md`:

```markdown
# Jev — levels and usage policy

Installed: <version / path>
Enable mechanism: <exact setting or command>
Level table (from Jev's own docs):
| Level | What it does | When to use |
|---|---|---|
| 1 | … | … |
…
| 10 | … | … |

Fetch policy for the Waffle conductor:
- Any file/web fetch goes through Jev. Never `curl` a documentation site directly.
- Start at the level Jev calls its default. Escalate ONE level per retry, and write the
  level used in the progress report when it is ≥ 7.
- Level 10 is allowed only for a file the conductor has already failed to fetch at 9, and
  the report must name the URL and the reason.
- Never fetch a URL that contains a credential, a pairing token, or the owner's data.
```

If Jev's own docs already define the ten levels, copy the table verbatim instead of
inventing descriptions. If Jev exposes a different number, record the real count and say so
in the report — the "ten" is the owner's requirement, not a fact to fake.

### 3.2 The bash gate

1. Find the gate's switch in Jev's docs/config (it may be a `jev bash` wrapper, a setting, or
   a shell hook). Turn it **on** for this project, not globally if a project scope exists.
2. If the gate is a wrapper command, wire it where Z-code runs shell commands (the tool's
   shell prefix / wrapper field) and record the exact wiring in `.zcode/JEV.md`.
3. Prove it works, both directions:

```bash
# must PASS through the gate
jev bash -- echo "gate ok"        # or the documented equivalent
# must be REFUSED by the gate
jev bash -- 'rm -rf /'            # or a command the gate blocks by policy
```

If the gate has no refusal rule you can trigger safely, prove only the pass-through and
record `gate verified: pass-through only` — never run a destructive test for real.

4. **Make sure the gate does not block the conductor.** Run its ten most common commands
   through it and record allow/deny: `git status`, `git diff`, `node node_modules/typescript/bin/tsc --noEmit`,
   `node node_modules/tsx/dist/cli.mjs --test …`, `ssh waffle@100.124.202.57 true`,
   `curl http://127.0.0.1:3081/`, `adb devices`, `sha256sum`, `unzip -l`, `mkdir -p`.
   If one is denied, add the narrowest allow rule Jev supports; if it cannot be allowed,
   write the exact exception in `.zcode/JEV.md` and tell the owner before the conductor runs.

### 3.3 The key: create `.env.local`

Create `app/.env.local` (already in `.gitignore` — verify with `git check-ignore .env.local`):

```dotenv
# Jev — file fetching + bash gate. Paste the API key after the `=`.
JEV_API_KEY=
# Optional overrides — fill only if Jev's docs name them.
# JEV_BASE_URL=
# JEV_LEVELS=10
# JEV_BASH_GATE=1
```

Then:

```bash
git check-ignore -v .env.local          # must print a rule, not nothing
set -a; . ./.env.local; set +a
[ -n "${JEV_API_KEY:-}" ] && echo "key: set" || echo "key: empty (owner will paste it)"
```

If Jev needs the key exported into its own config (not the repo env), write the loader that
reads `.env.local` into `~/.config/zcode/env` or the equivalent, and record it — **never copy
the key itself into a config file**.

Finish by printing the one command the owner runs after pasting the key:

```bash
set -a; . ./.env.local; set +a; jev whoami   # or Jev's documented identity check
```

---

## 4. MCP servers

Add these three, using Z-code's MCP config (discover the path in §1):

```json
{
  "mcpServers": {
    "playwright": {
      "command": "npx",
      "args": ["-y", "@playwright/mcp@latest", "--headless", "--isolated"]
    },
    "sqlite": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-sqlite", "/tmp/waffle-inspect.db"]
    },
    "fetch": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-fetch"]
    }
  }
}
```

- **playwright** — required for the tablet check. Install the browser once:
  `npx playwright install chromium` (if it is not already present). Verify by opening
  `about:blank` at 2960×1848 and 1848×2960 and taking a screenshot of each to
  `/tmp/waffle-playwright-*.png`.
- **sqlite** — optional but useful. It opens one fixed path at startup; it must point at
  `/tmp/waffle-inspect.db`, a **copy**. Never the live data. Verify with `select 1`.
- **fetch** — optional; Jev should be the primary fetcher. If both exist, the conductor uses
  Jev first and fetch only for a localhost URL Jev refuses.

If an MCP server entry already exists with a different command, keep the existing one and
record it. Do not add a filesystem MCP.

---

## 5. Android over USB (phone and tablet)

The owner will plug in the **Vivo X200 Pro** or the **Tab S9 Ultra** with USB debugging on.
You are making that one cable away from a fully automated install/test.

### 5.1 adb

```bash
export PATH="$HOME/Android/platform-tools:$PATH"
adb version
adb start-server
```

If `adb` is missing, install `android-tools-adb` (ask for sudo) and record it. Add the export
to `~/.bashrc` only if it is not already there.

### 5.2 udev, only if `adb devices` says `no permissions`

Detect the vendor ID from the cable, then write the rule **only for that vendor**:

```bash
lsusb | grep -Ei 'vivo|samsung|android'
# e.g. "Bus 003 Device 012: ID 2d95:6000 Vivo ..." → vendor 2d95
```

```bash
echo 'SUBSYSTEM=="usb", ATTR{idVendor}=="<VENDOR>", MODE="0666", GROUP="plugdev"' \
  | sudo tee /etc/udev/rules.d/51-android-<vendor>.rules
sudo udevadm control --reload-rules && sudo udevadm trigger
```

Ask the owner to run the two sudo lines if approvals are off; paste them ready to copy.
Do not add `plugdev` group memberships blindly.

### 5.3 The doctor

`scripts/adb-doctor.sh` is in the repo (committed with this kit). Run it with no device and
with the device:

```bash
bash scripts/adb-doctor.sh          # exit 1 + checklist when nothing is connected
# plug the phone, tap "Allow" on the RSA dialog, then:
bash scripts/adb-doctor.sh          # prints model, SDK, package state, permissions
```

Fix whatever it reports before calling this section done. Record the serials:

```bash
adb devices -l | tee -a .zcode/STATE.md
```

### 5.4 What the conductor may now automate

Record this in `.zcode/STATE.md` so the conductor knows the boundary:

| Yes, with adb | No, still the owner |
|---|---|
| `adb install -r` the APK on phone and tablet | tapping the USB-debugging "Allow" dialog the first time |
| `pm grant … POST_NOTIFICATIONS`, `appops set … SCHEDULE_EXACT_ALARM allow` | granting "Allow all the time" location through the **UI** if appops is not enough |
| battery whitelist (`dumpsys deviceidle whitelist +com.waffle.learnharness`) | judging whether a notification *felt* right |
| launch, force-stop, screenshots, `logcat`, `uiautomator`/`input` | unlocking a PIN-locked screen |
| share-intent test (`am start -a android.intent.action.SEND …`) | granting the camera/mic permission if the OEM dialog differs |
| airplane-mode offline capture test | — |
| `dumpsys notification` to prove a notification was posted | — |

Also record the **wireless** path for the tablet (Android 11+):
`adb pair <ip>:<port> <code>` then `adb connect <ip>:<port>` — the code is on the tablet's
"Wireless debugging" screen. Note it for the acceptance step.

Finally, the phone must reach the host itself: `adb shell ping -c 1 -W 2 100.124.202.57`
(needs Tailscale on the device, logged in). If it fails, install Tailscale on the phone and
tablet — that is the only network the app needs, and it is the one thing adb cannot set up
for the owner.

---

## 6. Repo scaffolding created by this session

Create/verify, then commit with explicit paths:

- `.zcode/STATE.md` — harness facts, discovered commands, device serials.
- `.zcode/JEV.md` — level table, fetch policy, gate wiring.
- `.zcode/skills/waffle-conductor/SKILL.md` — if Z-code loads project skills, write this
  (it is the conductor's short memory; keep it under 25 lines):

```markdown
---
name: waffle-conductor
description: Finish the LearnHarness Waffle build — worktrees, waves, gates, host deploy, device acceptance.
---

# Waffle conductor

- Repo /home/waffle/learnharness-rebuild; app/ = waffle/main, mobile/ = main, worktrees wt/<NN>.
- Node 26 is ~/tools/node26/bin (only `node`): node node_modules/typescript/bin/tsc --noEmit,
  node node_modules/eslint/bin/eslint.js ., node node_modules/tsx/dist/cli.mjs --test …
- One wave: _wave.mjs start Wn → one subagent per prompt in its worktree → finish Wn
  (merge + full suite). Never two finishes at once. A conflict is an ownership bug — stop.
- Workers own only their OWNERSHIP.md paths; explicit git add; no rebase/reset/push.
- Never touch ~/.config/LearnHarness (upstream) or ~/.config/LearnHarness Waffle/data (live);
  tests use LH_DATA_DIR=$(mktemp -d) before the first import.
- Never print auth.json, chatgpt-credentials.json, waffle-host.env, service-account keys.
- Host: ssh waffle@100.124.202.57; user units need XDG_RUNTIME_DIR=/run/user/$(id -u).
  Deploy only with scripts/host/upgrade.mjs.
- Fetch files/web through Jev per .zcode/JEV.md. Never `next dev` during a wave.
```

- `.env.local` — the Jev key placeholder (gitignored; do **not** commit).
- `scripts/adb-doctor.sh` — already in the repo.

```bash
git add .zcode/STATE.md .zcode/JEV.md
git commit -m "waffle(core): zcode setup — harness facts, jev policy, adb doctor"
git status --porcelain        # .env.local must NOT appear
```

If `.zcode/` is inside a path the build traces, add it to `.gitignore` instead of committing
— but the two markdown files are meant to be versioned.

---

## 7. Verify and report (the last turn must be a table)

Run the whole check list in one go and paste the result:

```bash
cd /home/waffle/learnharness-rebuild/app
echo "harness: $(zcode --version 2>&1 | head -1)"
SKILLS_CMD="${SKILLS_CMD:-zcode skill list}"
MCP_CMD="${MCP_CMD:-zcode mcp list}"
echo "skills:";  eval "$SKILLS_CMD" 2>/dev/null | grep -Ei 'superpowers|ponytail|caveman|graphify|jev'
echo "models:";  echo "GLM=$GLM_MODEL DEEPSEEK=$DEEPSEEK_MODEL"
echo "model-select:"; grep -i 'model selection' .zcode/STATE.md 2>/dev/null
echo "jev:";     jev --version 2>&1 | head -1
echo "jev key:"; { set -a; . ./.env.local; set +a; [ -n "${JEV_API_KEY:-}" ] && echo set || echo empty; }
echo "mcp:";     eval "$MCP_CMD" 2>/dev/null
echo "playwright:"; ls ~/.cache/ms-playwright 2>/dev/null | head -3
echo "adb:";     adb version | head -1; bash scripts/adb-doctor.sh >/dev/null 2>&1; echo "doctor exit=$?"
echo "git:";     git status --porcelain | head
```

Then output exactly this table, filled with what you saw:

| Item | Status | Version / path | Manual step, if any |
|---|---|---|---|
| superpowers | ready/manual | | |
| subagent model selection | on/off | | the setting to flip |
| GLM 5.3 Flash | ready/manual | `<exact id>` | |
| DeepSeek | ready/manual | `<exact id>` | |
| ponytail | ready/manual | | |
| caveman | ready/manual | | |
| graphify | ready/manual | | |
| jev (10 levels) | ready/manual | | |
| jev bash gate | ready/manual | | |
| `JEV_API_KEY` | set/empty | `.env.local` | paste the key, re-run the check |
| playwright MCP | ready/manual | | |
| sqlite MCP | ready/manual | | |
| adb | ready/manual | | |
| device authorized | yes/no | serial/model | plug in + tap Allow |

Then stop. Do not start the conductor from this session — the next prompt does that.
