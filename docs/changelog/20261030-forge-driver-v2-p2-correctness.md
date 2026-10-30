# Forge v2 Phase 2 — The Pipeline Decides Things

## Context

Phase 1 made the driver impossible to kill. It did not make the driver believe anything. Every
stage handoff was accepted as written: a planner that said `certainty: sure` got a generic
"Plan ready for review — how would you like to proceed?", whether `plan.md` had seven sections or
two. The gate asked the human to approve a document the host never showed them. A qa-reviewer
returning `certainty: sure` with an empty findings file was a clean review. `test_result: fail`
with no reason routed to the coder with an empty bug description. `docs-writer` ended the run the
moment its handoff appeared, so living documents left `pending` were silent, and the summary the
run finished with listed neither them nor the audit log that named them. Resume could not even find
a finished docs pass: the artifact scan started at `test-writer`, so a run whose last stage had
completed answered "no completed steps found".

Phase 2 puts a check between the handoff and the routing. The vocabulary for the check already
existed as prose — `agents/*.md` stage criteria, the rules in `scripts/nightly/gate.sh`, the
argument in `docs/todo/script-version_strict-gating.md`. It becomes code in
`scripts/forge/validators.mjs`, and the result travels with the gate: which file to read before
answering, which findings to weigh, and when a confident self-report is overruled.

Decisions: D5 (validators report, agents repair), D7 (`docs_sync` is a gate like any other).

---

## What changes

### `scripts/forge/validators.mjs` *(new)*

One function per stage — `validatePlan`, `validateCoder`, `validateReview`, `validateTests`,
`validateDocs` — each returning `{ok, problems, ...verdict}`. Section names, field spellings and
enum values come from `contract.mjs`, which derives them from `agents/*.md`; no validator hardcodes
an artifact string.

Validators read the run directory and never write to it. A validator that found a missing
`## Hazards` section and fixed it would be an agent with an unfalsifiable report, so the driver
reports the defect list and the stage owns the artifact.

`validatePlan` carries `gate.sh`'s rules verbatim where they already existed there: required
sections, a Reachability table with real rows and none marked `no` (the offending symbol named),
`[BLOCKING]` counted, and the `- researcher:` dispatch bullet required in `planner.md`'s `## did`.

`validateStage(runDir, stage)` wraps the five: it catches a throwing validator — a broken check is
a report of `ok: true` plus an `error`, not a dead run — and returns `unreadable: true` when the
handoff itself cannot be parsed, so the P1 recovery ladder owns that case instead of a validator
striking twice for one mistake.

### `scripts/forge/contract.mjs` *(modified)*

Added: `OPTION.APPLY`/`SKIP`, `GATES.docs_sync` (labels exactly `Apply`/`Skip`/`Abort`, because
`policy-auto.mjs` maps them without a special case; `free_text: Apply`), `GATE_FOR_STAGE`, the
plan/review/docs section tables, `REACHABILITY_VERDICT`, `OPEN_QUESTION_TAGS`, `REVIEW`,
`VALIDATOR_STRIKES`, `FINDINGS_HEADING`, `DIGEST_MAX_LINES`, `CERTAINTY_OVERRIDE`, `CHANGELOG_DIR`.

Every gate now declares `free_text`, cap gates included — `null` there is a decision, not an
omission: an unmatchable answer at a cap gate is refused and the gate re-emits, because there is no
rework branch left to route it into.

`RESUME_SCAN_ORDER` gained `docs-writer` and it leads: a docs handoff can mean the run is over or
that the user still owes a decision, and only the handoff's contents tell those apart.
`SUMMARY_LOG_FILES` lists each stage's artifact beside the log that produced it (`plan.md` with the
planner, `review-findings.md` with qa-reviewer, `docs-updates.md` with docs-writer).

### `scripts/forge/gates.mjs` *(modified)*

`gateView(state, gateName)` is now the only place a gate question is composed, and resume goes
through it too, so AC-P2-15 is a property of the code rather than a coincidence of two paths. The
view carries `question`, `digest`, `present_first`, and `certainty_override`. The digest is capped
(`DIGEST_MAX_LINES`, then `+N more`); no digest line is ever file contents.

Questions are addressed to a human. `certainty=unsure` no longer appears in one; a concern with no
detail behind it is omitted rather than printed as "no further detail provided"; a quoted concern
loses its trailing period so the sentence does not end in `..`.

### `scripts/forge/machine.mjs` *(modified)*

`recordFindings(state, stage)` runs after every accepted handoff, so the verdict is in state before
anything routes. When findings exist, `findingsRound` buys one correction round
(`VALIDATOR_STRIKES = 1`): the stage is re-invoked with its defect list under
`## Validator findings`. The second failure goes to that stage's gate via `GATE_FOR_STAGE` with the
defects in the digest. The counter stops at the cap — a reader of `state.json` seeing `1` knows the
stage got its one round.

`testFailureReason` is never empty: `escalate_reason`, else the derived narrative concern, else the
validator's problems, else a sentence naming the handoff file. A failing test routes to the coder
even when the handoff asks for the planner — a failing test is worked, not re-approved.

`composeSummary` assembles from artifacts rather than from memory, in R-P2-6's order — files
changed, test result, changelog, living docs applied / pending / skipped, design doc with status and
archive path, then the log listing — and returns `{text, details}`: the same information as prose
for the human and as an object for the next command. Absent upstream handoffs degrade to `none`.
`doneAction` makes completion state (`completed: true`, no pending action), so a resumed finished run
answers with the summary instead of inventing an error.

Approving a plan that carries `[BLOCKING]` questions is recorded: `history` gets
`approved-with-N-blocking`, so the trail says the human overrode it, not that it was never raised.

### `scripts/forge/run.mjs`, `scripts/forge/state.mjs`, `scripts/forge/handoff.mjs` *(modified)*

Resume: a state that says completed → `doneAction`; a gate → `resumeGate`, identical while the
artifact behind it is unchanged and rebuilt when it moved; no state file → artifact scan,
`docs-writer` first, which reconstructs `docs_sync` instead of aborting.

State gains `findings`, `finding_rounds`, `pending_findings`, `pending_docs`, `validator_errors`,
`gate_view`, `docs_skipped`, `completed`.

`handoff.mjs` gains `extractSectionLoose` (headings carrying suffixes, e.g.
`## pending — needs user decision`) and `extractLooseField`, which accepts both the bullet form
(`- tests: not-run`) and the prose form (`overall: clean`) because the agent templates use both.
`NO_DETAIL` and `hasDetail()` live here, next to the function that produces those placeholders.

### `scripts/prompts/docs-writer.md` *(modified)*

It used to say "Write the changelog" — one of four parts, and it omitted `planner.md`, the file
that carries `source_doc`. Now it names Parts A–D and their deliverables: changelog in
`{docs-dir}/changes`, living docs under `{living-docs-dir}`, design-doc closure, and
`{run_dir}/docs-updates.md` always, even when nothing changed. What cannot be graded goes under
`## pending — needs user decision` with the question, never edited on a guess.

### `commands/forge.md` *(modified)*

The `ask_user` branch reads `present_first.path` — one file, in full, before the options — and no
other file to prepare the question. `certainty_override` gets a one-line explanation; `digest`
lines print under the artifact; every action's `run_dir` is used rather than remembered; `done`
notes that `details` is machine-readable and needs no rendering.

`docs/todo/script-version_strict-gating.md` is marked superseded by this phase: what it argued for
now runs before every gate.

---

## Tests

`tests/scripts/acceptance/phase-2.test.mjs` — 18 scenarios, one per AC plus three supporting ones
(free text at the docs gate, gate-field carriage across every gate definition, template placeholder
hygiene), none skipped.

Two fixture rules made the suite honest. The fake host now writes contract-conforming artifacts for
each stage, otherwise a test of gate wording failed on a missing `review-findings.md` and every
clean scenario looked defective. And artifact fixtures fill gaps instead of overwriting, so a
scenario can put a pending-docs audit in place before docs-writer hands off — the case AC-P2-9 is
about.

Full suite: **126 pass / 0 fail / 32 skipped** (P3–P5 stubs). Legacy `forge-driver.test.mjs`
78/78, contract 8/8.

Goldens re-baselined (`node tests/scripts/record-golden.mjs`). The diffs are the intended ones:
`ask_user` actions gained `gate`, `run_dir`, `digest`, `present_first`; `done` gained `details`; the
log listing names `plan.md` and `docs-updates.md`; two new scenarios (`docs-apply`, `docs-skip`)
record the docs gate round-trip.

## Deviations from the phase document

- **`docs/workflow-template.md` was not created.** The file does not exist on this branch; P5 owns
  restoring it and rewriting the artifact list twice would only produce a conflict. The artifact
  list lives in `SUMMARY_LOG_FILES` and in the `done` summary, where the host actually reads it.
- **`{pending_docs}` stayed out of the template.** The Apply path appends the pending list as a
  driver-rendered block under its own heading (`## Pending documents`), the same mechanism as
  `## Validator findings`. A placeholder in the file would be an unfilled brace in any path that
  does not use it; `p2_templates_render_clean` pins that no template leaks one.
- **AC-P2-11 says the summary lists skipped docs "under pending".** They get their own section
  (`living docs skipped:`) and `living_docs.pending` shows none: the user decided, so it is no
  longer a debt. Both halves are asserted.
- **Superseded legacy tests were migrated, not deleted.** The four the phase document lists now
  assert the P2 behavior in place — including the cap-gate resume test, which used to document the
  gap as "not a bug" and now asserts byte-identical questions.
- **`{docs-dir}` remains unresolved in recorded prompts**, by design: `bootstrap.md` substitutes it
  at install time.

## Deliberately unchanged

- Routing, escalation budgets, gate set beyond `docs_sync`: P3 and P4.
- Validators repairing artifacts, even where the repair is obvious (a `tests: not-run` field could
  be filled in). Reporting is the driver's job.
- What `docs_sync` does unanswered, and anything else automatic: P4.

## Still open

- The three `certainty` tallies (`escalations`, `invocations`, `finding_rounds`) overlap; P3's event
  log replaces them with one per-cause ledger.
- `validateDocs` reads the audit log's loose headings. If `agents/docs-writer.md` renames a section,
  the contract table catches it only if someone re-derives — P4's `doctor` should diff these.
- P2.5 follow-up: a plan written by hand, not by the planner, will show contract findings the user
  did not cause. The bar is human-passable (approve anyway), and the digest names the rule.
