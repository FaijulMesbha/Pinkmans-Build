# Handoff — moved

**The one canonical handoff document is [`../HANDOFF.md`](../HANDOFF.md)** (workspace root:
`/home/waffle/learnharness-rebuild/HANDOFF.md`). Read that first — it covers the current
condition, architecture, security rules, open problems, plans and the deploy runbook.

This file stays as a pointer so the many `docs/` references to "HANDOFF.md" still resolve.

---

## State at a glance (2026-11-05)

- **Version** `0.3.9-waffle.0` · **HEAD** `c591735` (guest sessions) · working tree clean.
- **Gates** tsc 0 · eslint 0 · suite **3800/3800**.
- **Host** (ASUS, `waffle@100.124.202.57`): `waffle-host` (loopback :3081 + tailnet listener)
  and `waffle-guest` (:3090, guest floor) both **active**; `waffle-ml` inactive between uses.
- **Devices**: Android phone + laptop, both owner role; guest invite revoked (mint on demand).
- **Open first**: rotate `LH_DESKTOP_API_SECRET` (leaked by a `set -x` trace on 2026-11-05);
  then rebuild the AppImage (still 0.3.8) and have the owner accept the guest flow.

Fork law (deviations + reasoning) is `docs/waffle.md` (#1–#49); as-built layering is
`docs/architecture.md` §15; host runbook is `docs/host-setup.md`.
