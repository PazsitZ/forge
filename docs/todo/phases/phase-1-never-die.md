---
status: design
date: 2026-10-19
phase: P1
tags: [plan, forge-driver, phase]
source_doc: docs/todo/forge-driver-v2-design.md
plan: docs/todo/forge-driver-v2-plan.md
branch: forge-v2/p1-never-die (from forge-v2/p0-rebase)
vehicle: manual implementation, harness-gated
---

# P1 — Never die

## Goal

Make the pipeline impossible to kill with a protocol slip or an unfamiliar artifact shape.
This phase carries the fault that most likely ended the first attempt: the driver's handoff
parser cannot read the format master's agents are told to write (F17), so after P0 every
stage would end in `error`. It also removes the fault that silently skipped rework (F3) and
the one that rejected plain-language answers (F2).

## Scope

- files to create: `scripts/forge/interpret.mjs`
- files to modify: `scripts/forge/handoff.mjs` (real parser + validator),
  `scripts/forge/state.mjs` (atomic write, `invocations` fingerprints, `retries`),
  `scripts/forge/machine.mjs` (recovery ladder, `wait` action),
  `scripts/forge/gates.mjs` (`free_text`, `note`, `interpretation` fields; new
  `mode_ambiguous` gate), `scripts/forge/contract.mjs` (`wait` action,
  `agent_output_invalid` gate, `mode_ambiguous` gate, retry cap),
  `scripts/forge-driver.mjs` (stdin read, existence-checked mode detection,
  `--user-response` retained), `commands/forge.md` (executor rules),
  `tests/scripts/acceptance/phase-1.test.mjs`
- files to read for context: `master:agents/planner.md:246-270` (handoff shape),
  `scripts/nightly/report.py:104-120` (the bare-form parser that proves the format),
  `docs/todo/forge-driver-v2-design.md` D3/D4/D6/D13

## Requirements

- **R-P1-1** — Canonical handoff form is a bare JSON object followed by a line containing
  only `---`, then narrative (SC-handoff-1), matching `master:agents/planner.md:248`. Parsing
  order: leading bare object → fenced block before the first `---` → fenced block anywhere
  (deprecated, logged). The result carries which form was found, and the event trail records
  it.
- **R-P1-2** — Handoff validation against `contract.mjs` produces a defect list, never an
  exception: `agent` mismatch, missing required field, out-of-enum `status`/`certainty`/
  `test_result`, `escalate: true` without `escalate_to`/`escalate_reason`. Normalisations:
  `test_result` case- and synonym-folded to `pass|fail`; missing `certainty` treated as
  `unsure`; unknown enum value is a defect, not a silent default.
- **R-P1-3** — Recovery ladder per the design table: missing handoff, stale handoff, or
  invalid handoff re-emit `invoke_agent` for the same stage with a `## Correction required`
  block appended to the rendered task prompt naming the defects. Three consecutive failures
  per stage open `agent_output_invalid` with `Retry` / `Proceed anyway` / `Abort`.
- **R-P1-4** — Every invoke records a content fingerprint of the target handoff before the
  agent runs; a handoff is accepted only when its fingerprint differs
  (`invocations[stage].fingerprint`). mtimes are not consulted.
- **R-P1-5** — A protocol slip is never fatal: `next` while awaiting an answer with no stdin
  re-emits the identical `ask_user` with a `note`; a second `next` with nothing new returns
  `wait`; `error` survives only for unreadable-or-unwritable state and driver contract
  violations.
- **R-P1-6** — Answers are read from stdin when present (heredoc-safe, multi-line, verbatim);
  `--user-response` remains accepted through the same code path, stdin winning if both are
  given. No answer text is ever interpolated into a shell command by the driver.
- **R-P1-7** — `interpret.answer(text, options)` is total: exact label → case-insensitive
  prefix → ordinal → keyword → free text. Free text resolves to the stage's rework branch and
  the emitted action carries `interpretation` describing what the driver did with it.
- **R-P1-8** — State writes are atomic (`write` to `.tmp` then `rename`), and a corrupt state
  file produces an `error` that names the file and the run directory rather than a stack
  trace.
- **R-P1-9** — Mode detection uses the filesystem: existing directory → `resume`; existing
  `*.md` file → `doc-first`; a path-shaped argument that does not exist → `mode_ambiguous`
  `ask_user` (`Treat as an idea` / `Abort`) with no run directory created; plain text →
  `idea-first`.
- **R-P1-10** — `commands/forge.md` states the loop the driver now supports: run the command,
  act on the action, never stop on `wait` or on a `note`, pipe the user's answer to stdin
  verbatim, and re-run `next` after an `invoke_agent` completes.

## Acceptance criteria

| id | criterion | harness scenario | stage criteria |
|---|---|---|---|
| AC-P1-1 | A handoff written as a bare JSON object + `---` is parsed; a fenced block still parses; the chosen form is reported | `p1_handoff_bare_form` | SC-handoff-1 |
| AC-P1-2 | A handoff whose `agent` field names a different stage is a defect: the same agent is re-invoked, routing does not move | `p1_handoff_agent_mismatch` | SC-handoff-2 |
| AC-P1-3 | `test_result: "PASSED"` and `"passed"` read as `pass`; a missing `certainty` opens the stage's gate instead of advancing; `certainty: maybe` is a defect | `p1_handoff_enums` | SC-handoff-3, SC-test-1 |
| AC-P1-4 | Expected handoff absent → `invoke_agent` for the same stage with a correction note, `retries` incremented, exit code 0 | `p1_missing_handoff` | SC-handoff-1 |
| AC-P1-5 | After a `Revise`, calling `next` while `planner.md` is unchanged re-invokes the planner; the plan gate is **not** re-emitted and no stale plan reaches the coder | `p1_stale_handoff` | SC-handoff-5 |
| AC-P1-6 | Two `next` calls with nothing new → second returns `wait`, state unchanged, no duplicated ledger entry | `p1_double_next` | — |
| AC-P1-7 | `next` while awaiting an answer with no stdin re-emits the byte-identical question with a `note` | `p1_protocol_slip` | — |
| AC-P1-8 | `looks good, go ahead` resolves to `Approve` at `plan_approval` and the action carries the interpretation | `p1_free_text_gate` | — |
| AC-P1-9 | `2` selects the second option; `proceed anyway` at `coder_unsure` selects `Proceed anyway`; `abort` at `review_approval` aborts | `p1_ordinal_and_prefix` | — |
| AC-P1-10 | A multi-line answer containing `"`, `` ` ``, `$(` and a newline arrives in `{correction}` verbatim; `$(touch /tmp/PWNED)` does not create the file | `p1_stdin_verbatim` | — |
| AC-P1-11 | Three consecutive invalid handoffs for one stage open `agent_output_invalid` with the accumulated defect list and `Retry`/`Proceed anyway`/`Abort` | `p1_retry_cap` | SC-handoff-1..4 |
| AC-P1-12 | Existing directory resumes; existing `.md` goes doc-first; a non-existent path-shaped argument opens `mode_ambiguous` and creates no directory; plain text goes idea-first | `p1_mode_detection_fs` | — |
| AC-P1-13 | A state file truncated to invalid JSON yields `error` naming the path and run directory; normal writes leave no `.tmp` files behind | `p1_state_atomic` | — |
| AC-P1-14 | Across the eight protocol slips the harness can produce, no call returns `error` or exit 1, and every action is one of `invoke_agent`, `ask_user`, `wait` | `p1_no_fatal_protocol` | — |

## Legacy tests superseded in this phase

Rule from the index: a test is deleted only in the commit that lands its replacement.

| legacy test | line | replaced by |
|---|---|---|
| `next while awaiting user_response but --user-response omitted -> error` | 177 | AC-P1-7 |
| `unrecognized response text for a gate's options -> error listing valid options` | 190 | AC-P1-8, AC-P1-9 |
| `bare --user-response flag with no value at all -> graceful error` | ~120 | AC-P1-6 (no value is now just "no answer") |
| `expected handoff file missing -> error action` | 738 | AC-P1-4 |
| `expected handoff file has no fenced json block -> error action` | 747 | AC-P1-1 |
| `expected handoff file has unparsable json in the fenced block -> error action` | 757 | AC-P1-2, AC-P1-3 |

Every other legacy test must stay green throughout the phase; one that fails after a
recovery-ladder change means the change reached past its scope.

## Implementation steps

1. Unskip `tests/scripts/acceptance/phase-1.test.mjs` scenarios one at a time as each lands
   (R-P0-6). Add the fixtures `handoffBare`, `handoffFenced`, `handoffYaml`,
   `handoffWrongAgent` to `fake-host.mjs`, generated from
   `master:agents/planner.md:246-270` rather than invented.
2. Implement `scripts/forge/handoff.mjs`: `parse(path)` (form detection order per R-P1-1) and
   `validate(payload, stage)` returning `{ok, defects}`. Point
   `routeAfterStage`/`resumeGateQuestion`/`doResume` at it, deleting
   `scripts/forge-driver.mjs:66-72`. AC-P1-1..3.
3. Make `saveState` atomic in `scripts/forge/state.mjs` and add the corrupt-state message.
   AC-P1-13. Keep the `escalations` map untouched — it is P3's work, and the legacy
   escalation tests must stay green through this phase.
4. Add `invocations` to state and the fingerprint helper (size + content hash). Record the
   fingerprint inside `invokeAgent`, and gate acceptance in `machine.acceptsHandoff`.
   AC-P1-5.
5. Build the recovery ladder in `scripts/forge/machine.mjs`: a `defects` → `invoke_agent`
   path that appends `## Correction required` to the rendered prompt, a per-stage
   `retries` counter, the `agent_output_invalid` gate, and the `wait` action. Add the action
   and gate to `contract.mjs`. AC-P1-4, AC-P1-11.
6. `[parallel]` Implement `scripts/forge/interpret.mjs` (R-P1-7) and the stdin/argv channel in
   `scripts/forge-driver.mjs` (R-P1-6) together — they share only the function boundary
   `interpret.answer(text, options)`, so neither blocks the other's tests. AC-P1-6..10.
   `--user-response` is routed to the same handler, not left as a second implementation.
7. `[parallel]` Rewrite `commands/forge.md` to the loop in R-P1-10. It depends on the
   behavior, not the code, so it can be drafted while step 6 lands; its check is behavioral:
   the pi/Claude templates must describe `wait`, `note`, `interpretation` and stdin exactly as
   the driver emits them. AC-P1-7, AC-P1-10.
8. Replace mode detection at `scripts/forge-driver.mjs:474-476` with the filesystem checks and
   the `mode_ambiguous` gate, moving run-directory creation after the decision (AC-P1-12).
9. Add the property scenario `p1_no_fatal_protocol` enumerating the slips: no stdin, double
   `next`, answer with no prompt, `--run` at a directory mid-invoke, answer after `done`,
   `next` during `mode_ambiguous`, empty stdin, whitespace-only stdin. AC-P1-14.
10. Delete the superseded legacy tests listed above, each in the same commit as its AC
    scenario, naming the AC id in the commit message.
11. Re-record the golden transcripts (the ideal run is unchanged by design — if the parity
    diff is not empty for the ideal path, a recovery change leaked into the happy path),
    run the full suite, merge `forge-v2/p1-never-die`.

## Phase hazards

- **The recovery ladder can mask a broken agent prompt.** If a stage's template asks for
  something the agent cannot satisfy, the ladder re-invokes it three times per run and the
  run looks alive while burning subagent calls. The `retries` counter and the eventual gate
  make it visible; AC-P1-11 pins the ceiling, and P3's event log gives the tally.
- **`wait` invites host loops.** A host that re-runs `next` in a tight loop gets identical
  `wait` actions; `commands/forge.md` must tell the executor to stop and wait for the agent,
  not to poll. Covered by AC-P1-6 and the step 7 template check.
- **Free-text interpretation is a judgment call the user can lose.** A mis-read answer must be
  visible in the emitted action before the next agent runs (AC-P1-8's `interpretation`), and
  `Revise`-style gates remain re-answerable until resolved.
- **Keeping `escalations` while adding `invocations`** leaves two counters alive for one
  phase; P3 removes the old one. Do not "improve" the escalation semantics here.

## Out of scope

- Validators, gate digests, `present_first`, the docs gate, summary changes (P2).
- Per-cause ledger, `events.jsonl`, `status`, state version enforcement (P3).
- `--policy`, `forge.json`, `doctor`, nightly (P4).
- Any change to what agents do — only what they must emit.

## Open questions

- **[RESOLVED]** pi's `bash` tool streams a **quoted** heredoc to the child's stdin — verified on the
  host and recorded in `scripts/prompts/executors/pi.md:143`, with a temp file and `< file` kept as the
  documented fallback. The argv path stays supported (R-P1-6) because an answer must never reach the
  shell as code.
- **[RESOLVED]** It cannot happen. `certainty` is in `COMMON_HANDOFF_REQUIRED`
  (`contract.mjs:232`), so a handoff without it fails the field rules and arrives at the report as a
  `defects` line (`report.py:166-170`), not as a silently blank stage row.
