# Run 20261030-142846 — Forge v2 Phase 0 (manual)

**Not a `/forge` run.** Phase 0 of the v2 plan is specified as hand-implemented, because the phase
builds the harness that later phases test through. This directory records the work in pipeline style
for traceability with real runs; the per-stage handoff files you would normally find here are absent
because no stage agent was invoked.

- Branch: `forge-v2/p0-rebase`
- Plan: `docs/todo/forge-driver-v2-plan.md` (P0) · Phase detail: `docs/todo/phases/phase-0-rebase-and-contract.md`
- Design: `docs/todo/forge-driver-v2-design.md` (D1 rebase, D2 contract, F13 drift)
- Changelog: `docs/changelog/20261030-forge-driver-v2-p0-contract-split.md`

## Commits

| Commit | What |
| --- | --- |
| `fc89c13` | fake-host harness + five golden transcripts recorded **before** any refactor |
| `a534bce` | `scripts/forge/contract.mjs`, driver vocabulary routed through it |
| `f5bab07` | driver split into `scripts/forge/*`, entry reduced to argv + dispatch |

## What was built

`scripts/forge/contract.mjs` — one home for pipeline vocabulary (stages, gate ids and data, option
labels, certainty/status/test-result grades, run filenames, handoff field tables, template names,
summary strings), derived from the JSON front-matter and narrative headings in `agents/*.md`.

`scripts/forge/` modules, split along the driver's existing seams with bodies moved rather than
rewritten: `config` (paths), `util` (error + timestamps), `state`, `handoff`, `templates`, `gates`,
`machine` (routing), `run` (verbs). Dependency direction is one way: `run` → `machine` →
`gates`/`handoff`/`templates` → `contract`.

`scripts/forge-driver.mjs` — 636 lines to a CLI entry point. Public interface untouched:
`start --args "<task>"`, `next --run <dir> [--user-response "<text>"]`.

`tests/scripts/` — `fake-host.mjs` (subprocess host simulator), `record-golden.mjs`, five golden
transcripts, `contract.test.mjs` (purity + consistency).

## Method: pin, then move

Goldens were recorded against the pre-split driver and re-recorded after every step, with
`diff -r` against the previous copy. The claim "the split changed nothing" rests on those transcripts
being byte-identical, not on reading the diff. Same for the 81 legacy tests, re-run after each commit.

## What went wrong (worth keeping)

The split introduced two regressions that the pinned behavior caught and the diff did not:

1. The rewritten entry point invented `--run-dir` and a `resume` verb. The real CLI is `--run`, and
   resume is reached by passing a run directory to `start`.
2. `doResume` re-emitted an open gate through a new local helper, dropping `askUser`'s unknown-gate
   validation.

`parseArgv` was also rewritten when the rule for this phase was *move verbatim*; restored from
`git show`. Separately, the first version of the purity checker reported four false positives because
it scanned comments, and three contract-test failures were bugs in the tests, not in the contract —
reading the actual assertion text before theorizing is what untangled it.

## Verification

- `node tests/scripts/test_forge-driver.mjs` → 81 pass / 0 fail (unchanged at every commit)
- `node --test tests/scripts/contract.test.mjs` → 8 pass / 0 fail
- `node tests/scripts/record-golden.mjs` → 5 transcripts (8/10/9/11/12 steps, all end `done`),
  byte-identical to the pre-split baseline

## Still open in phase 0

- Re-derive the twelve `scripts/prompts/*.md` templates against current `agents/*.md` prose
- Update the `bootstrap.md` placeholder table
- Rename `test_forge-driver.mjs` → `forge-driver.test.mjs` so `node --test tests/scripts/` finds it
- Delete retired `scripts/nightly/gate.sh` / `nightly-forge.sh`; stamp `commands/forge-autopilot.md`
  deprecated (both files are untracked in this checkout, so edits land on disk only)
