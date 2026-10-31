---
status: design
date: 2026-10-19
phase: P3
tags: [plan, forge-driver, phase]
source_doc: docs/todo/forge-driver-v2-design.md
plan: docs/todo/forge-driver-v2-plan.md
branch: forge-v2/p3-legibility (from forge-v2/p2-correctness)
vehicle: /forge run on the P2 branch (first dogfooded phase)
---

# P3 — Legible and bounded

## Goal

Count rework by cause instead of by agent, keep an append-only trail of every decision the
machine made, state the run's version, and answer "where did this run get to?" without
reading prose. This is the phase that makes a failed run diagnosable — the gap that left the
first attempt's failures unexplainable — and it is the first phase executed *by* the pipeline
it is fixing.

## Scope

- files to create: `scripts/forge/ledger.mjs`, `scripts/forge/log.mjs`
- files to modify: `scripts/forge/state.mjs` (`version: 2`, `ledger`, v1 refusal),
  `scripts/forge/machine.mjs` (counting sites, `rework_cap` gate routing),
  `scripts/forge/gates.mjs` (`rework_cap` builder with cause),
  `scripts/forge/contract.mjs` (`REWORK_CAUSES` as the ledger key list, `rework_cap` gate,
  event line schema), `scripts/forge-driver.mjs` (`status` verb, single emit path),
  `docs/workflow-template.md` (document `events.jsonl`),
  `tests/scripts/acceptance/phase-3.test.mjs`
- files to read for context: `docs/todo/forge-driver-v2-design.md` D8, the nine counting
  sites listed in the index's reachability table, `scripts/nightly/story.py` (flat
  `key: value` front matter, a format worth reusing for the event trail)

## Requirements

- **R-P3-1** — `state.ledger` is keyed by `contract.mjs`'s `REWORK_CAUSES`:
  `planner_revise`, `planner_escalation`, `coder_clarify`, `coder_review_fix`,
  `coder_user_fix`, `coder_test_fix`. Each cause caps at 3. The
  `state.escalations` map and its `:196,231,240,264,298,324,344,363` sites are deleted in
  this phase, not left alongside.
- **R-P3-2** — The cap gate is a single `rework_cap` gate carrying `cause`, `count`, `cap` and
  a question that names the cause in plain words ("The plan has been sent back for revision
  3 times…") and states concretely what `Proceed anyway` would do for that cause. Options:
  `Retry` / `Proceed anyway` / `Abort`.
- **R-P3-3** — `Retry` resets **that cause's** counter only, leaving every other budget
  intact; `Proceed anyway` advances and records that it did.
- **R-P3-4** — Every run keeps `events.jsonl` in its run directory, one JSON object per line,
  append-only. The **only** way an action reaches stdout is through `log.emit(action)`, so no
  code path can produce an unlogged decision.
- **R-P3-5** — An event line records `ts`, `verb`, `action`, `stage` or `gate`, and, when
  applicable: rendered `template`, raw answer text, `interpretation`, resolved route,
  validator/rejection `defects`, the affected `ledger` entry, and `policy`.
- **R-P3-6** — `state.json` carries `version: 2`. A state file with a missing or lower
  version is refused: the `error` action names the file, the version found, the version
  required, and the escape (resume from artifacts by removing the state file), and the driver
  does not rewrite the file.
- **R-P3-7** — `status --run DIR` prints, as JSON: run directory, current stage, what it is
  awaiting, the live gate with its artifact, the ledger, the last action and last defect, the
  artifacts present, and the exact next command. Exit code 0 for a readable run; a refusal
  per R-P3-6 exits non-zero with the same explanation. `status` never advances state.
- **R-P3-8** — Resume reconstructs a cap gate from the ledger so the resumed question is
  byte-identical to the live one, closing the dual-path gap that P0's parity tests document as
  current behavior.
- **R-P3-9** — Resuming appends `resumed` to the trail; existing lines are never rewritten or
  truncated.

## Acceptance criteria

| id | criterion | harness scenario | stage criteria |
|---|---|---|---|
| AC-P3-1 | Two `Clarify` rounds, two review-`Fix` rounds and two test-fix rounds in one run trigger no cap; the ledger shows `{coder_clarify: 2, coder_review_fix: 2, coder_test_fix: 2}` | `p3_ledger_independent` | — |
| AC-P3-2 | A third `plan_approval` `Revise` opens `rework_cap` with `cause: planner_revise`, `count: 3`, `cap: 3` | `p3_ledger_cap_per_cause` | — |
| AC-P3-3 | `Retry` at `rework_cap` zeroes only that cause; a later revise for a *different* cause still has its full budget; `Proceed anyway` advances and is recorded | `p3_cap_gate_options` | — |
| AC-P3-4 | An ideal run's `events.jsonl` has exactly one line per emitted action, in order, each carrying the R-P3-5 keys, ending with the `done` action | `p3_events_trail` | — |
| AC-P3-5 | A gate answer appears as a line with the raw text, the interpretation, and the resolved route | `p3_events_answer_recorded` | — |
| AC-P3-6 | A rejected handoff (P1 ladder) and a validator override (P2) each appear with their defect lists | `p3_events_defects_recorded` | SC-handoff-1..4 |
| AC-P3-7 | `status` mid-run reports stage, awaiting, live gate with its artifact path, ledger, and the next command, exit 0, state unchanged | `p3_status_running` | — |
| AC-P3-8 | `status` on a completed run reports `done` plus the summary pointer and does not re-invoke agents | `p3_status_completed` | — |
| AC-P3-9 | A state file without `version: 2` is refused with path, found version, required version and the artifact-resume escape; the file is byte-identical afterwards | `p3_v1_refused` | — |
| AC-P3-10 | Resuming at a cap gate shows the identical question, cause, count and options as the live path | `p3_resume_cap_gate_parity` | — |
| AC-P3-11 | Resume appends to `events.jsonl`; prior lines are unchanged and the line count only grows | `p3_events_append_only` | — |

## Legacy tests superseded in this phase

| legacy test | line | replaced by |
|---|---|---|
| `shared escalations.coder budget: two Fix rounds plus a test-writer bounce -> coder_fix_cap` | 306 | AC-P3-1, AC-P3-2 |
| `plan_approval: Revise 3 times -> plan_revise_cap gate` | — | AC-P3-2, AC-P3-3 (renamed gate) |
| `plan_revise_cap: Retry resets the counter` | — | AC-P3-3 |
| `processAfterCoder: escalate-to-planner, cap reached -> planner_escalation_cap` | — | AC-P3-2 (cause-named cap) |
| `processAfterCoder: clarify cap reached -> coder_clarify_cap` | — | AC-P3-2 |
| `processAfterTestWriter: source bug, cap reached -> coder_fix_cap` | — | AC-P3-2 |
| `processAfterDocsWriter: done even when earlier handoffs are missing` | 725 | kept for degradation, extended by AC-P3-4 for the trail |

## Implementation steps

1. Run this phase through `/forge` on `forge-v2/p2-correctness` with the phase document as
   input. The run is itself evidence for D15; commit its transcript and artifacts under
   `docs/workflow/` (P5 moves one of them to `examples/`).
2. Add `REWORK_CAUSES` as the ledger key list in `contract.mjs` and implement
   `scripts/forge/ledger.mjs` (`bump`, `count`, `reset`, `exhausted`). Map each of the nine
   legacy `escalations` sites to exactly one cause in a comment-to-code table in the module
   header, then replace the sites. AC-P3-1..3.
3. Implement the single `rework_cap` gate in `gates.mjs` (cause-aware question text, `Retry`
   resetting one cause) and route it from every cap check. AC-P3-2, AC-P3-3.
4. Implement `scripts/forge/log.mjs` and funnel **all** action emission through it: replace
   the direct `console.log(JSON.stringify(...))` calls in `machine.mjs` and the CLI with
   `log.emit`. This step is the one that makes R-P3-4 true and is easy to do half-way —
   AC-P3-4's line-per-action count is the check.
5. Record answers, interpretations, defects and ledger deltas in the emitted lines.
   AC-P3-5, AC-P3-6.
6. Bump state to `version: 2` and implement the refusal in `state.mjs`. AC-P3-9.
7. Add the `status` verb to `scripts/forge-driver.mjs`, reading state, artifacts and the log
   tail; document it in `commands/forge.md` so the executor can answer "what is the state?".
   AC-P3-7, AC-P3-8.
8. Cap-gate resume parity via the shared builder; add the resume trail entries. AC-P3-10,
   AC-P3-11.
9. Document `events.jsonl` in `docs/workflow-template.md` with one example line per action
   kind, and add `events.jsonl` to the run-file list `contract.mjs` exposes.
10. Delete the superseded legacy tests with their AC ids named in the commits; run the full
    suite plus the golden parity (the golden gains `events.jsonl` expectations and the
    renamed cap gate, nothing else). Merge `forge-v2/p3-legibility`.

## Phase hazards

- **The single emit path is easy to fake.** If any branch prints an action directly, AC-P3-4's
  count still passes for the happy path while an error path leaks. Assert the count for
  every scenario in the suite, not only the ideal run.
- **Dogfooding P3 means the driver orchestrates its own repair.** If the driver still has a
  latent fatal path, the phase stalls rather than failing cleanly. Mitigation: run it with
  `status` in hand, and if the run aborts, finish the phase manually and record the abort in
  the phase's evidence — do not hand-patch the state file to get unstuck.
- **Per-cause budgets raise the ceiling on churn.** Six causes at 3 each allows far more
  bouncing than the old shared 3. That is the intent (D8), but watch the first dogfood run's
  ledger for a cause that hits 2 routinely — that signals a prompt problem, not a budget
  problem.
- **`events.jsonl` grows on retry storms.** Three rejects per stage plus validator output is
  bounded (tens of lines); do not add rotation, and keep lines small by referencing defect
  lists rather than embedding file contents.

## Out of scope

- Policies, config file, doctor, nightly, autopilot deletion (P4).
- Second host and repository hygiene (P5).
- Statistical analysis of the trail beyond `status` — nothing consumes `events.jsonl` yet
  except humans and P4's open question about send-back counts.

## Open questions

- **[RESOLVED]** Neither. `story.py` is only front-matter access for story files (`list` / `get` /
  `stamp`) — it has no stage columns to source. Stage columns live in `report.py`, and it does both:
  stages derived from handoffs (`report.py:156`), gates and policy from `events.jsonl` (`:158-159`,
  `gate_rows()` at `:77-96`).
  A stage with a handoff but no event still shows; a gate with no handoff still shows.
- **[RESOLVED — with a caveat]** `status` stays JSON: it is one contract for both hosts, the nightly
  and scripts read it, and the executor's job is to say it in a sentence — `pi.md:175-192` and
  `claude.md` both tell it which fields to read. Caveat, stated honestly: the committed pi run never
  called `status`, so the rendering was checked in the templates, not observed. If the next dogfood
  shows a host dumping raw JSON at a human, that is the trigger to add a `--prose` flag — not before.
