---
id:            NNN-short-slug        # must match filename; becomes branch nightly/<id>
title:         One-line imperative summary
priority:      2                     # 1 = first, higher = later
status:        pending               # pending | running | complete | failed | timed-out
# --- stamped by the runner, leave blank ---
branch:
run:
verdict:
started:
finished:
---

## Goal

What should be true when this is done. Two or three sentences, outcome not
implementation.

## Why

The problem this solves. The planner uses this to break ties when the Goal
underdetermines an approach.

## Acceptance criteria

- [ ] Observable, checkable statements — these become the test-writer's targets
- [ ] Prefer "X returns Y for input Z" over "X works correctly"

## Scope

Files, modules, or subsystems this may touch.

## Out of scope

Explicit non-goals. The auto policy treats anything here as forbidden, not merely
deprioritised — this is your main lever for bounding an unattended run.

## Decisions already made

Pre-answer the forks you care about, so the pipeline does not choose for you:

- <fork> → <decision>, because <reason>

## Open to the pipeline

Forks you are happy for it to resolve on its own. Anything not listed here and
not in "Decisions already made" still gets resolved, but lands with lower
confidence in the plan's `## Autopilot decisions` section, which is what the
morning report hoists.

## Constraints

Performance budgets, backwards-compat requirements, env vars, migrations.
Say what the unattended run does *not* have — no live services, no containers, a
scratch data directory — and which tests can therefore pass. A story whose
acceptance criteria need production infrastructure fails at 02:00 for a reason no
agent can fix.

## References

Links to `docs/`, `docs/changes/`, prior runs, or `docs/lessons/` entries that
bear on this.
