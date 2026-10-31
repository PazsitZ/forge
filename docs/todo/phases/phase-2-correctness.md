---
status: design
date: 2026-10-19
phase: P2
tags: [plan, forge-driver, phase]
source_doc: docs/todo/forge-driver-v2-design.md
plan: docs/todo/forge-driver-v2-plan.md
branch: forge-v2/p2-correctness (from forge-v2/p1-never-die)
vehicle: manual implementation, harness-gated
---

# P2 — Correct: validators, artifacts at the gate, the full stage set

## Goal

Make the pipeline decide things instead of accepting them. Stage artifacts are checked
against the stage criteria in the plan index, a wrongly-confident `certainty` is overridden
with the concrete defects listed, gate questions carry the file you are being asked to
approve, and `docs-writer` becomes a stage with a contract and a gate instead of a formality
that ends the run. Resume stops inventing errors.

## Scope

- files to modify: `scripts/forge/validators.mjs` (all five validators),
  `scripts/forge/gates.mjs` (`present_first`, `digest`, `certainty_override`, `docs_sync`
  gate), `scripts/forge/machine.mjs` (validation step after each stage handoff,
  `routeAfterDocsWriter`, `composeSummary`, resume ordering and completed-run handling),
  `scripts/forge/contract.mjs` (`GATE_ARTIFACTS`, `VALIDATORS`, `docs_sync`, digest shape),
  `scripts/forge/state.mjs` (docs fields, `completed` flag),
  `scripts/prompts/docs-writer.md` (`{pending_docs}` block for the Apply path),
  `scripts/prompts/planner-revise.md` and `coder-fix-review.md` (defect-list injection),
  `commands/forge.md` (print `present_first.path` in full),
  `docs/workflow-template.md` (artifact list incl. `docs-updates.md`),
  `tests/scripts/acceptance/phase-2.test.mjs`
- files to read for context: `master:commands/forge.md:72` (the plan-validation step),
  `master:commands/forge.md:213-256` (docs-writer task, `docs_sync` gate, summary block),
  `master:agents/docs-writer.md` (Parts A–D), `scripts/nightly/gate.sh` (the validator rules
  being ported), `docs/todo/script-version_strict-gating.md`

## Requirements

- **R-P2-1** — `validators.mjs` exports one function per stage, each returning
  `{ok, problems: [string]}` from `contract.mjs`'s section and field declarations:
  `validatePlan` (SC-planner-1..6), `validateCoder` (SC-coder-1..4), `validateReview`
  (SC-qa-1..4), `validateTests` (SC-test-1..4), `validateDocs` (SC-docs-1..5). Validators
  read run-directory files and never write or repair them.
- **R-P2-2** — A validator failure never blocks a human and never advances silently: the
  stage's `certainty` is reported to the gate as overridden (`certainty_override:
  "sure -> unsure"`), the problems appear in the gate `digest`, and the next revise/fix prompt
  receives them as a `## Validator findings` block ahead of the user's own correction.
- **R-P2-3** — `[BLOCKING]` in the plan's `## Open questions` is reported in the digest as
  blocking approval; a human may still approve it and the approval records that they did.
- **R-P2-4** — Every `ask_user` carries `present_first: {path, heading}` naming the artifact
  the decision is about: `plan_approval` → `plan.md`, `review_approval` →
  `review-findings.md`, `testwriter_unsure` → `test-writer.md`, `docs_sync` →
  `docs-updates.md`, `agent_output_invalid` → the offending stage log. `commands/forge.md`
  reads that one file and shows it in full before asking; nothing else may be read.
- **R-P2-5** — `docs-writer` is routed like every other stage: its handoff is parsed and
  validated, `certainty: dont-know` or a non-empty `docs_pending` opens `docs_sync`
  (`Apply` / `Skip` / `Abort`), `Apply` re-invokes docs-writer with the pending list injected
  into the same template, and only a clean second handoff or an explicit `Skip` reaches
  `done`.
- **R-P2-6** — `composeSummary` reports, in this order: files changed, test result, changelog
  path, living docs applied, living docs pending, `design_doc` with its status and archive
  path when set, and the run-directory log listing including `docs-updates.md`. Absent
  upstream handoffs degrade to `none`, never a crash (the legacy behavior for that case is
  kept).
- **R-P2-7** — Resume is repaired: `docs-writer` joins the artifact scan as the most advanced
  stage; a run whose state says completed returns the summary instead of
  `unexpected awaiting value: null`; an artifact-only resume from a `docs-writer.md` log
  reconstructs `docs_sync` rather than aborting; every gate's resumed question is
  byte-identical to the live one including its digest.
- **R-P2-8** — The coder's and qa-reviewer's fix prompts carry the validator findings plus the
  user's instruction, each under its own heading, so a defect cannot be lost behind prose.
- **R-P2-9** — `gate.sh`'s rules move into `validatePlan` verbatim where they already exist
  there (Reachability verdicts, `[BLOCKING]`, researcher-dispatch record), and the document
  `docs/todo/script-version_strict-gating.md` is marked superseded by this phase.

## Acceptance criteria

| id | criterion | harness scenario | stage criteria |
|---|---|---|---|
| AC-P2-1 | A `plan.md` missing `## Reachability` yields problems, `certainty_override: "sure -> unsure"`, and the missing section named in the digest | `p2_plan_sections_missing` | SC-planner-1 |
| AC-P2-2 | A Reachability row verdict of `no` is reported as a defect naming the row, and blocks `sure` | `p2_plan_reachability_no` | SC-planner-2 |
| AC-P2-3 | A `[BLOCKING]` open question is flagged as blocking in the digest; `Approve` still works and the event trail records that a blocking plan was approved | `p2_plan_blocking` | SC-planner-4 |
| AC-P2-4 | A `planner.md` with no `- researcher:` bullet is a defect surfaced in the digest | `p2_plan_researcher_missing` | SC-planner-5 |
| AC-P2-5 | After a validation failure, `Revise` renders a prompt containing `## Validator findings` with the defects **and** the user's own correction text | `p2_revise_carries_defects` | SC-planner-1 |
| AC-P2-6 | A qa handoff claiming `certainty: sure` with an empty `review-findings.md` is re-invoked once, then gated with the defect list | `p2_qa_empty_findings` | SC-qa-2, SC-qa-3 |
| AC-P2-7 | `review_approval` carries `present_first` pointing at `review-findings.md` and a digest containing the verdict | `p2_review_present_first` | SC-qa-1 |
| AC-P2-8 | `test_result: fail` with a source cause routes to `coder-fix-testbug` with a reason (from `escalate_reason`, derived narrative, or validator problem text — never empty) | `p2_test_fail_routing` | SC-test-3, SC-test-4 |
| AC-P2-9 | A docs-writer handoff with `certainty: dont-know` opens `docs_sync` with `Apply`/`Skip`/`Abort`; it does not produce `done` | `p2_docs_gate_opens` | SC-docs-5 |
| AC-P2-10 | `Apply` re-invokes docs-writer with the pending list injected; a clean second handoff then reaches `done` | `p2_docs_apply_reinvokes` | SC-docs-2 |
| AC-P2-11 | `Skip` reaches `done` and the summary lists the skipped docs under pending | `p2_docs_skip` | SC-docs-2 |
| AC-P2-12 | The `done` summary carries files changed, test result, changelog path, living docs applied and pending, design doc with status and archive path, and a log listing that includes `docs-updates.md` | `p2_summary_full` | SC-docs-1..4 |
| AC-P2-13 | Resuming a completed run returns the summary and does not re-invoke any agent | `p2_resume_completed_run` | — |
| AC-P2-14 | Resuming a directory whose newest artifact is `docs-writer.md` reconstructs `docs_sync`; it does not abort with "no completed steps found" | `p2_resume_docs_writer_latest` | SC-docs-5 |
| AC-P2-15 | For each gate, the resumed question and digest are byte-identical to the live ones, including a validator override | `p2_gate_digest_resume_parity` | — |

## Legacy tests superseded in this phase

| legacy test | line | replaced by |
|---|---|---|
| `docs-writer handoff -> done with a composed summary (files, test result, changelog, log listing)` | 709 | AC-P2-12 |
| `resume with no state file: picks test-writer.md when it is the most advanced handoff present` family (scan-order assumptions) | 524-dependent | AC-P2-13, AC-P2-14 |
| `resume: dual-path cap gate gap — documented current behavior, not a bug` | — | AC-P2-15 (the gap closes) |
| `processAfterTestWriter: test_result fail without escalate_reason falls back to narrative-derived concern` | — | AC-P2-8 |

## Implementation steps

1. Unskip `phase-2.test.mjs` scenarios as they land. Extend `fake-host.mjs` with artifact
   fixtures written to master's shapes: a conforming `plan.md` (from
   `master:agents/planner.md` `## plan.md format`), `review-findings.md` with `## Verdict`,
   `docs-updates.md`, and a docs-writer handoff carrying `docs_updated`/`docs_pending`/
   `design_doc`.
2. Implement `validatePlan` first — it has the most existing text to port, from
   `scripts/nightly/gate.sh` and `master:commands/forge.md:72` — plus the digest assembly and
   `certainty_override` in `gates.mjs`. AC-P2-1..4.
3. Wire the validation step into `machine.routeAfterStage` for the planner path: run
   `validatePlan` before building the `plan_approval` question, attach `present_first` and
   `digest`. AC-P2-1..5, AC-P2-7.
4. Injection of findings into rework prompts: one shared helper
   `appendFindings(promptText, problems)` used by `planner-revise`, `coder-fix-review`,
   `coder-fix-user`, `coder-fix-testbug` and the P1 correction block, so the same shape
   appears everywhere (R-P2-8). AC-P2-5.
5. `[parallel]` `validateReview` + `validateTests` (SC-qa-*, SC-test-*) — disjoint from
   `validateDocs`, and both depend only on `contract.mjs` sections, which do not change in
   this phase. Neither may edit `contract.mjs`; new section names go through the index owner.
   AC-P2-6, AC-P2-8.
6. `[parallel]` `validateDocs` + `docs_sync` gate + `routeAfterDocsWriter` + the
   `{pending_docs}` block in `scripts/prompts/docs-writer.md`. AC-P2-9..11.
7. `composeSummary` rewrite against master's block (`master:commands/forge.md:252-256`) with
   degradation for missing handoffs. AC-P2-12.
8. Resume: add `docs-writer` to the scan order at `machine.mjs` (from
   `scripts/forge-driver.mjs:524`), add the `completed` state handling, and reconstruct
   `docs_sync` from artifacts. AC-P2-13, AC-P2-14.
9. Resume parity for every gate including digests (one table-driven scenario). AC-P2-15.
10. `commands/forge.md`: add the single scoped read of `present_first.path` and the
    instruction to print it in full before the options. Re-verify the pi-facing wording
    matches what the driver emits (P5 renders the pi variant).
11. Mark `docs/todo/script-version_strict-gating.md` superseded by this phase and delete the
    superseded legacy tests listed above in the same commits as their AC replacements.
12. Re-run the parity golden (the ideal path must still match, now with digests added to
    `ask_user` actions — the golden gains those fields and nothing else changes), full suite,
    merge `forge-v2/p2-correctness`.

## Phase hazards

- **Validators produce false positives on hand-written plans.** A plan written by hand rather
  than by the planner will fail section checks and show defects the user did not cause. The
  bar stays human-passable (R-P2-2), the digest names the rule, and AC-P2-3 pins that
  `[BLOCKING]` warns rather than blocks a human.
- **Digest bloat.** `present_first` plus a long problem list plus the plan text the executor
  prints can swamp the orchestrator context. Cap the digest at the problems plus open
  questions, one line each, and never inline file contents in the payload.
- **Validation before gate means two reads of the same artifact.** If the planner rewrites
  `plan.md` after its handoff, the digest describes a file the user then reads differently.
  The validator runs immediately before the question is built, and the fingerprint from P1 is
  re-checked — a changed `plan.md` re-runs validation rather than reusing a stale digest.
- **The docs gate is new to the auto path** (P4 consumes it) — keep its option labels exactly
  `Apply`/`Skip`/`Abort` so `policy-auto.mjs` can map them without special cases.

## Out of scope

- Ledger, event log, `status`, state version enforcement (P3).
- Any auto/unattended behavior, including what `docs_sync` should do unanswered (P4).
- `doctor`, config file, nightly (P4).
- Copilot (deferred).

## Open questions

- **[RESOLVED]** The key names are `docs_updated` and `docs_pending` — confirmed against
  `master:agents/docs-writer.md:316-317`, and `contract.mjs:274-275` lists those two. Master's naming
  won, as required.
- **[RESOLVED]** It does. `agents/planner.md:183` carries the section and `:221` states the rule; the
  validator enforces it (`validators.mjs:155-162`, empty-with-no-rows is a defect). The live pi run in
  `examples/workflow/run-20261031-125958/` produced a plan with `## Hazards` (`plan.md:35`), and the trail's first
  send-back was a Hazards-row defect (`## Hazards has text but no rows`) — proof the check fires on
  real output, not just on fixtures.
