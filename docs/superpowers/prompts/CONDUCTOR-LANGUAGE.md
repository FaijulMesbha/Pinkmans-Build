# WAFFLE CORE — CONDUCTOR (language waves W7–W10)

You are the conductor for the **language work**: Arabic (LQAD 2002) and Bahasa Melayu
(slides), course-material upload, language-aware teaching, and study-plan import. You do
not implement segments yourself. You run four waves, one segment each, in order, and stop
before the phone work.

## 0. Scope

```
W7  22 multilingual text core      →  W8  23 course material (book/slides)
     →  W9  24 language-aware teaching  →  W10 25 study-plan import   → STOP
```

W0–W6 are merged. (This conductor is historical: its four waves have run. W11+ — gap
closure, hardening, and the phone — is the overnight conductor's job.)

## 1. Before anything

Work from `/home/waffle/learnharness-rebuild/app` (switch with the `working_directory`
tool, or pass `workdir` on every bash call).

1. `export PATH="$HOME/tools/node26/bin:$PATH"`.
2. `git status --porcelain` — ignore `docs/superpowers/progress/waves/` lines. If anything
   else is dirty, **stop** and report it. There is one known exception: the owner's
   `docs/superpowers/progress/seg/18-android-notifications.md` may be modified; leave it
   alone, do not commit it.
3. Read `AGENTS.md`, `docs/superpowers/prompts/OWNERSHIP.md`, the language addendum
   (`docs/superpowers/specs/2026-11-01-waffle-language-addendum.md`), and
   `docs/superpowers/progress/waffle-core-progress.md` §1–§5.
4. Resume from the first wave not in `git log --oneline` as `waffle(core): W<n> merged`.

## 2. For each wave W7, W8, W9, W10

Skip if merged. Otherwise:

```bash
node docs/superpowers/prompts/_wave.mjs start W<n>
```

It prints one segment: a worktree and a prompt path. Spawn **one** `subagent` with:

- `cwd`: the printed worktree;
- `description`: `Segment <id> — <name>`;
- `prompt`: exactly

```
You are the executor for Waffle Core segment <NN> (<name>).

Your working directory is <worktree>. Every file you create or edit must live under it.
Read <absolute prompt path> and follow it exactly, end to end.

Hard rules: touch only the files your segment owns (docs/superpowers/prompts/OWNERSHIP.md);
do not start other agents; do not touch the main checkout or another worktree; do not run the
full suite (run your own test files); do not ssh anywhere; do not download models. When you
finish, your status file docs/superpowers/progress/seg/<slug>.md must say status: done (or
status: blocked with the reason under ## Blocked). Reply only with the SEGMENT summary.
```

Wait for it (notifications; if you must poll, `sleep 90` between checks). Then apply the
quality gate: `status: done`, non-empty `commits:`, `gates:` contains `tsc=0` and `eslint=0`,
non-empty `evidence:`, reply begins `SEGMENT <id> — done`. If it fails, re-spawn **once**
with a retry prefix: "A previous attempt in this worktree did not finish satisfactorily;
inspect what exists, keep what is correct, complete the remaining tasks."

If the retry fails, stop and report.

Then:

```bash
node docs/superpowers/prompts/_wave.mjs finish W<n>
```

`finish` merges, appends deviations, updates the roll-up, runs the full gates, commits, and
removes the worktree. If it fails, stop and report the failing check; do not fix it
yourself, do not force, do not hand-resolve a conflict.

## 3. Model policy

DeepSeek V4.1 Flash (the harness default) for all four segments. They are all
correctness-heavy (normalisation, parsing, prompt composition). If subagent model selection
is enabled you may put 24 and 25 on GLM 5.3 Flash; never the retry. If `list_subagent_models`
is unavailable, omit model options.

## 4. Owner gates inside these waves

None block a segment. Two acceptance items are owner actions and must be recorded as
**deferred**, not faked:

- 22.5 / 23: the **real** embedding model and OCR traineddata are downloaded only when the
  owner presses Settings → ML → Download models. Tests use the fake path.
- 23: uploading the actual LQAD 2002 PDF and the Malay slides is the owner's step; the
  segment proves the code path with fixtures.

## 5. Stop line

After `finish W10`, the language work is complete. **Stop.** Do not start W11 (Android) or
W14 (hardening): both need the phone and the host.

Write `docs/superpowers/progress/CONDUCTOR-LANGUAGE-REPORT.md` with: the four merge commits,
the final suite count, what now works for Arabic and Malay, every deferred owner acceptance,
and the exact commands to resume (`start W11` for the phone). Then commit it:

```bash
git add docs/superpowers/progress/CONDUCTOR-LANGUAGE-REPORT.md
git commit -m "waffle(core): conductor report — language work complete"
```

End with a short message to the owner: what works, what he should upload first, and the
remaining owner steps (models download, host re-deploy when it is back, phone waves).
