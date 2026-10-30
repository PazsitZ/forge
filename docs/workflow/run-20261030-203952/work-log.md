# Run 20261030-203952 — Forge v2 Phase 2 (manual)

**Not a `/forge` run.** Phase 2 is hand-implemented like P0 and P1: it changes the driver that the
pipeline exercises, so running the pipeline to change it would test the old driver. This directory
records the work in pipeline style for traceability. The per-stage handoff files a real run holds are
absent — no stage agent was invoked.

- Branch: `forge-v2/p2-correctness` (from P1 HEAD `2337b7d`)
- Phase detail: `docs/todo/phases/phase-2-correctness.md`
- Design: `docs/todo/forge-driver-v2-design.md` — D5 (validators report, agents repair),
  D7 (`docs_sync` is a gate like any other)
- Changelog: `docs/changelog/20261030-forge-driver-v2-p2-correctness.md`
- Tracker: `docs/todo/forge-driver-v2-tracker.md` — P2 section, 15/15 checked

## What was built

`scripts/forge/validators.mjs` (new) — five stage validators returning `{ok, problems, verdict}`,
read-only, vocabulary from `contract.mjs`. `validatePlan` carries `gate.sh`'s rules: required
sections, Reachability rows (none marked `no`, symbol named), `[BLOCKING]` count, the
`- researcher:` dispatch bullet. `validateStage` catches a throwing validator and stands down when
the handoff itself is unreadable, so the P1 ladder owns that case.

`scripts/forge/gates.mjs` — `gateView` is the single composer of question, `digest`,
`present_first`, `certainty_override`; live and resumed gates go through the same builder, so
resume parity is structural. Digest capped, no file contents. Questions addressed to a human: no
enum values, no empty concern placeholders, no doubled periods.

`scripts/forge/machine.mjs` — findings recorded after each accepted handoff; one correction round
(`VALIDATOR_STRIKES = 1`) with the defects under `## Validator findings`, then the stage's own gate
via `GATE_FOR_STAGE`; `test_result: fail` always reaches the coder with a reason that is never empty;
`composeSummary` rebuilt from artifacts in R-P2-6's order returning `{text, details}`; `doneAction`
makes completion a state; blocking-plan approvals recorded in `history`.

`scripts/forge/run.mjs` / `state.mjs` / `handoff.mjs` — completed-run resume returns the summary;
artifact-only resume scans `docs-writer` first and reconstructs `docs_sync`; state gained
`findings`, `finding_rounds`, `pending_findings`, `pending_docs`, `validator_errors`, `gate_view`,
`docs_skipped`, `completed`; handoff gained loose section and field extraction.

`scripts/forge/contract.mjs` — `docs_sync` with the exact `Apply`/`Skip`/`Abort` labels
`policy-auto.mjs` expects; `free_text` declared on every gate (`null` for cap gates); summary log
list extended with `plan.md` and `docs-updates.md`.

`scripts/prompts/docs-writer.md` — now names Parts A–D and their deliverables, and passes
`planner.md`, the file carrying `source_doc`, which it previously omitted.

`commands/forge.md` — the scoped read of `present_first.path` before the options, digest and
`certainty_override` handling, `run_dir` per action, `details` on `done`.

## Verification

| Check | Result |
| --- | --- |
| `tests/scripts/acceptance/phase-2.test.mjs` | 18/18, zero skipped |
| Full suite `node --test tests/scripts/*.test.mjs tests/scripts/acceptance/*.test.mjs` | 126 pass / 0 fail / 32 skipped (P3–P5 stubs) |
| Legacy `tests/scripts/forge-driver.test.mjs` | 78/78 |
| Contract `tests/scripts/contract.test.mjs` | 8/8 |
| Goldens | re-recorded; diffs limited to gate fields, `done.details`, log list, two new docs scenarios |

## Deviations

Recorded in full in the changelog: `docs/workflow-template.md` left to P5 (the file does not exist
on this branch); `{pending_docs}` implemented as a driver-appended block rather than a template
placeholder; skipped docs listed in their own summary section instead of folded into pending;
superseded legacy tests migrated rather than deleted.
