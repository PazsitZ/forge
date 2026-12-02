# Unreleased documentation

Everything in this directory documents work that has **not been released**. Nothing here belongs in
the root [README](../../README.md), and nothing here has an install path yet.

| File | What it covers | Release gate |
|------|----------------|--------------|
| [`README.driver.md`](README.driver.md) | README draft for the Node-driver pipeline | the driver reaching a release |
| [`install-claude.md`](install-claude.md) · [`install-copilot.md`](install-copilot.md) · [`install-pi.md`](install-pi.md) | per-host install layouts for the driver version | same |
| [`architecture.md`](architecture.md) | driver layers, repository layout, module map | same |
| [`documentation-sync.md`](documentation-sync.md) | full living-doc grading and design-doc closure rules | can ship earlier — the rules also describe the released docs-writer |

Branches involved: `forge-v2/p0` … `forge-v2/p5-hosts-hygiene`. Nightly and unattended runs
(`--policy auto`, `hooks/tool_guard.py`) are unreleased with the driver. The harness that schedules
them is its own repository, <https://github.com/PazsitZ/nightly>, which depends on this one and not
the reverse; what is still under `scripts/nightly/` here is the superseded original — the runner with
the two python helpers it calls, and a report renderer with its handoff adapter — kept only while two
acceptance guards need this repo's `report.py`, and nothing runs it.

**At release:** replace the root README with `README.driver.md`, move these five files up to `docs/`,
re-point their `../../` links to `../`, and delete this index.
