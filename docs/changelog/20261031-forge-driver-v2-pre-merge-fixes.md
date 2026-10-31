# Forge v2 — pre-merge findings, and the routing hole they opened

## Context

The v2 plan was audited scenario by scenario before merge: all 69 planned scenarios have landed tests
(78 names, 161 tests green), and the scripted half of the manual walkthrough was run against the real
CLI in eight throwaway projects. Three of those runs found things the suite could not see, and one of
them was a routing hole that had been sitting in the plan as D3 since phase 2.

- **A gate answer of `looks good` approved a run the user was trying to stop.** `interpret.mjs` tried
  ordinals before keywords, and matched `ok` inside `looks`. `not ok` read as `1` → **Approve**;
  `the build is broken` read as `1` too, because `one` matched the word-ordinal list. Three dangerous
  readings of the most irreversible option in the pipeline, all from the ordering of a matcher, none
  caught: `p1_free_text_gate` only fed the matcher things that were meant to work.
- **The nightly harness lost the run identity it was given.** `run_dir` is assigned inside a function
  and never exported, so `forge-driver next` resolved a run by mtime and silently advanced a
  *different* run — the invariant "the driver never guesses which run you mean" does not survive a
  second project in `docs/workflow/`.
- **Findings that named only test files were sent to the coder** (D3), whose own definition forbids it
  from editing `tests/`. The round returned nothing, the strike counter moved, and the run died at a
  cap gate complaining about a handoff that was technically fine.

## Changes

### `scripts/forge/interpret.mjs` — keywords first, negation vetoes

Resolution order is now: exact label → `Label:` prefix → keyword → ordinal → free text. A free-text
line can no longer reach **Approve** or **Proceed anyway** while it carries a negation (`no`, `not`,
`don't`…), a question opener (`what`, `why`, `how`, `could`, `should`, `is it`, `does it`) or the word
`unsure`. `ok`, `fine`, `good`, `yes` match whole words, so `looks` and `book` match nothing. Word
ordinals count only when bare (`2`) or suffixed (`first one`), so `one more time` is **Revise** and not
**Retry**.

### `scripts/nightly/nightly-forge.sh` — run identity, asserted

`run_dir` is captured out of `start`'s JSON, a missing path is a hard failure with the payload on
stderr, and both `next` calls pass `--run "$run_dir"`.

### `scripts/forge/machine.mjs`, `scripts/forge/contract.mjs` — D3

New rework cause `testwriter_review_fix`. `ownerOfFindings()` reads the file paths out of the finding
lines: all of them test paths → the test-writer gets the work; a source path, mixed paths, or no path
at all → the coder, as before. It applies both where the reviewer escalates and where a human answers
the review gate with `Fix the findings` — the human's own words win when they name a file. The action
carries a note saying the coder is barred from `tests/`, and the cause joins the ledger, so the loop is
capped and reported like every other send-back. The coder's bar itself is unchanged: writing the tests
is not the job of the stage that wrote the code.

### Guards added

| Guard | Catches |
|---|---|
| `p1_negation_never_approves` (phase-1) | all three misreads, for both Approve and Proceed anyway |
| `p4_nightly_argv_contract` (phase-4) | validates every `forge-driver` invocation in the harness against the flags that verb requires — the machine checks the loop, not a grep |
| `p4_nightly_loop_reaches_done`, `p4_nightly_loop_never_answers_a_gate` (phase-4) | run `nightly-forge.sh` itself in a throwaway repo against a driver stub: every `next` must name the run `start` returned, the loop must reach `done`, and an `ask_user` must stop the story rather than be answered here |
| `p2_test_only_findings_route_to_test_writer` (phase-2) | test-only findings go to the test-writer, mixed go to the coder, and an instruction naming source still goes to the coder |
| `p3_ledger_cap_per_cause` (phase-3) | the new cause runs out at the same cap gate as the others |
| `p5_diagram_matches_contract` (phase-5) | `assets/pipeline.py`'s drawn stage labels are compared to `contract.mjs`'s `STAGES`, so a renamed stage fails the suite instead of redrawing a green picture |

Each guard was mutation-verified: the gate deleted, the assignment removed, the classifier pinned to
`coder`, a stage renamed in the diagram — one red test each time. Stripping `--run` from the harness
returns OPEN-1, and turns three red: the argv contract and both loop scenarios.

### Hygiene

`.pi/` is ignored rather than tracked — it is an install target like `.claude/`, and the tracked source
is `agents/`. Stale `[VERIFY]` markers across the plan, the design and the six phase documents were
answered with what the code does and where, three items were retagged `[POST-MERGE]` with the data they
are waiting on, and `bootstrap.md` now states the Node floor (20) that `doctor` enforces.

## Known limits

The nightly harness still assumes Claude Code (binary name, permission-mode flag) — recorded in the
README and in design D12, not fixed here, and it is the reason M-8 of the manual walkthrough still has
to be run against a real night: the automated loop test drives a stub, not a model. Confirmation of
non-exact gate reads (D6's machinery) remains deferred, recorded with its reasoning, as does reading
seven mornings of `events.jsonl` to give `AUTO_SEND_CAP` a number that means something.
