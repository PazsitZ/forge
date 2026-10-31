# Forge v2 Phase 3 — The Run Explains Itself

## Context

Phase 2 made the pipeline check its own work. Two questions still had no answer without
archaeology. *Why did this run stop?* and *where did this run get to?*

The first was a counting problem. Take-1 kept one integer per stage in `state.escalations` and
charged it for any send-back. The coder had three distinct loops — the reviewer escalating, the
user asking for a fix, the tests failing — and all three drew on the same budget, so two review
fixes plus one test fix plus one user instruction ended the run. The gate that ended it said the
same thing in every case: the maximum number of escalations had been reached. It named no loop,
no count, and no consequence. A human choosing `Proceed anyway` could not know what proceeding
meant, because the sentence was written for no particular situation.

The second question had no answer at all. State describes the present moment; nothing described
what had happened. What a human typed at a gate, how the driver read it, which template the answer
rendered, which defect rejected a handoff three times — none of it survived the call that produced
it. Diagnosing "this run bounced a lot" meant reading five handoff files and inferring. And a host
that simply wanted to know where a run stood had two options, both wrong: read prose, or call
`next` — which answers a gate, so asking a question changed the run.

Phase 3 makes the ledger the single source of rework decisions, and gives every decision a line in
an append-only trail. It adds `status`, a read that answers "where is it?" and changes nothing.

Decisions: D8 (per-cause budgets, replacing the shared counter).

---

## What changes

### `scripts/forge/ledger.mjs` *(new)*

`seedLedger`, `reworkCount`, `bumpRework`, `reworkExhausted`, `resetRework`, `ledgerSnapshot`, keyed
by `contract.mjs`'s `REWORK_CAUSES`: `planner_revise`, `planner_escalation`, `coder_clarify`,
`coder_review_fix`, `coder_user_fix`, `coder_test_fix`, each capped at `REWORK_CAP = 3`.

An unknown cause throws. A typo'd cause that silently returned zero would buy a loop unlimited
budget, which is the failure this module exists to prevent.

### `scripts/forge/log.mjs` *(new)*

Two jobs, one module: the single door to stdout, and the decision trail.

`emit(action, {trail})` prints the JSON line and appends the `events.jsonl` record. `verb(name, fn)`
wraps a verb so the call's context — stage, gate, answer, interpretation, template, route, defects,
rework delta — is collected by the code that knows it and attached to the action through a `WeakMap`
rather than passed along by every caller. `trace()` merges into the current call's context; callees
add what they know without changing signatures.

`appendEvent` swallows write failures and returns `false`: the trail is a record of decisions, not a
participant in them, and a read-only filesystem must not abort a healthy run (AC-P1-14's rule
outranks the trail). `readEvents` skips malformed lines and reports how many, so one damaged line
does not hide the run behind it.

### `scripts/forge/contract.mjs` *(modified)*

`REWORK_CAUSES` became a table of cause records, each carrying the `stage` it belongs to, a `plain`
sentence ("The plan has been sent back for revision"), the `artifact` a human should read, the
`heading` for it, and what `advance_says` — the concrete consequence of `Proceed anyway`. One gate
therefore asks six specific questions.

Added: `REWORK_CAUSE`, `REWORK_CAUSE_IDS`, `REWORK_CAP`, the single `rework_cap` gate (`Retry` /
`Proceed anyway` / `Abort`, `free_text: null`), `RUN_FILES.EVENTS`, `STATE_VERSION = 2`, `VERB`,
`TRAIL_EVENT`, `EVENT_KEYS`, `TRAIL_FOUND`, `RUN_STATUS`, `AWAITING_LABEL`, `CLI_COMMAND`.
`SUMMARY_LOG_FILES` gained `events.jsonl`.

Retired: the five separate cap gates (`plan_revise_cap`, `planner_escalation_cap`,
`coder_clarify_cap`, `coder_fix_cap`, `testwriter_cap`), `ESCALATION_STAGES`, and the
`escalations` state map — deleted in this phase, not shadowed.

### `scripts/forge/state.mjs` *(modified)*

New state declares `version: 2`. `loadState` checks the version on every read, not only on creation,
because a run can be resumed weeks later by a driver that is not the one that started it.
`loadStateOrRefusal` returns a refusal that names the file, the version found, the version required,
and the escape: move or delete the state file and run `start` on the run directory, which rebuilds
from the artifacts already there. The file is not rewritten — repairing an unknown state format by
guessing would spend budgets the run already used.

### `scripts/forge/machine.mjs` *(modified)*

Every send-back route now spends through one helper, `rework(state, cause, vars, sendBack)`: if the
cause has budget it performs the send-back, if not it parks `state.rework_gate = {cause, count, cap,
vars}` and opens `rework_cap`. Nine counting sites became one. The gate handler refunds one cause on
`Retry` and re-performs the parked send-back, advances via `REWORK_ADVANCE` on `Proceed anyway` —
recording `proceed-anyway:<cause>` in history — and aborts naming the cause and the limit.

A new `invokeAgent` clears a parked `rework_gate`: a fresh send-back supersedes the blocked one.
Route decisions are traced by a `routeAfterStage` wrapper, and handoff rejections and validator
findings trace their defect lists, so the trail is written by the code that decides rather than by a
caller remembering to log.

### `scripts/forge/gates.mjs` *(modified)*

A `rework_cap` builder reads `state.rework_gate`: the question quotes the cause sentence, the count
and cap, what `Retry` re-runs, and what `Proceed anyway` hands over (`cause.advance_says`). The
digest lists every non-zero budget (`rework spent — coder_user_fix: 3/3`) plus the reason that
triggered it. `present_first` comes from the cause, so a plan revision asks for `plan.md` and a
review fix asks for `review-findings.md`. Because the cause lives in state, a resumed cap gate is the
same bytes as the live one (R-P3-8) — there is no second path that rebuilds the sentence from
narrative.

### `scripts/forge/run.mjs` / `forge-driver.mjs` *(modified)*

Verbs are wrapped (`doStart`, `doNext`, `doResume`, `doStatus`); internal verb-to-verb calls use the
untraced implementations so one host call produces one trail line. `resume` appends a `resumed`
marker — what it found, which stage and gate it picked up at — before the line for the action it
answered with.

`status --run DIR` reports run directory, stage, what it awaits (`user` / `agent` / `none`), the live
gate with the artifact to read first, the ledger snapshot, the last action read from the trail, the
last defect, the artifacts present, and the exact command that continues the run; a completed run also
reports its summary. It writes no state and appends no event, and the entry point passes
`trail: false` for it, so a host can watch a run as often as it likes. With no state file it answers
`no_state` plus the `start` command that can rebuild from artifacts. The entry point exits non-zero
only for `error`; gates, waits and rejected handoffs exit 0, because they are the pipeline working.

### Docs and host contract

`commands/forge.md` gains the `status` verb, the `cause`/`count`/`cap` fields on the one gate that
carries them (print the question as written — the choice is about that artifact), the exit-code rule,
and the run-directory rule: never write into one. `README.md` gains per-cause budgets, the cap gate's
three options, and a "Watching a run" section. `docs/workflow-template.md` is new: what a run
directory contains, who writes each file and who reads it, and the `events.jsonl` schema with one
example line per action kind.

### Tests

`tests/scripts/acceptance/phase-3.test.mjs` — 11 landed scenarios, AC-P3-1..11, all green.
`p3_ledger_cap_per_cause` drives all six causes through the real CLI, which is what caught two causes
that had been wired to the wrong stage. `p3_events_trail` counts trail lines against printed actions
for **every** scenario, not just the ideal run, and asserts no module writes stdout outside `emit()`.
`p3_status_running` / `_completed` / `_v1_refused` / `_events_append_only` each assert that the file
they read is byte-identical afterwards.

Legacy cap tests in `tests/scripts/forge-driver.test.mjs` were rewritten against the unified gate
rather than deleted: they cover the same transitions, and one now asserts that the cap sentence is
identical however the loop was reached — by gate answer or by agent escalation — because the ledger,
not interpolated prose, is the source.

`contract.test.mjs` gained a rule that every cause names a stage, a plain sentence, an artifact and
an advance, plus a check that the retired cap gates stay retired. Goldens were re-baselined once: the
only change is `events.jsonl` appearing in the completed run's log list.

---

## Deviations

- **`escalations` was deleted outright**, per R-P3-1, so any state file from before this phase is
  unreadable by design. The refusal path is the migration: rebuild from artifacts.
- **`status` reports `awaiting` as `user` / `agent` / `none`** rather than the state enum, since the
  answer is for a human and `AWAITING.USER_RESPONSE` is not.
- **`REWORK_CAUSES` grew from a list of six strings to a table of records.** The single gate cannot
  ask a cause-specific question from a bare key list (R-P3-2 demanded the sentence and the concrete
  consequence); the ledger still keys off the same names.
- **`coder_review_fix` and `coder_test_fix` were re-pointed.** They were recorded against the coder,
  who does not decide to escalate; the reviewer and test-writer do. `coder_clarify` stays on the
  coder, who is the one admitting uncertainty. Discovered by driving every cause in AC-P3-2.
- **The legacy cap tests were migrated, not deleted** as the phase step suggested. Their transitions
  are still worth covering at the unit level; the AC scenarios cover the same ground end-to-end.
- **`events.jsonl` records the template name, not the prompt text** (R-P3-5 asks for the rendered
  template). The text is reproducible from template plus state, and embedding it would bloat the
  trail on retry storms, which the phase hazard calls out.
- **The `policy` key is reserved and never written.** Policies arrive in P4; the field list and the
  docs name it now so the schema does not change underneath later phases.
- **`docs/workflow-template.md` was created here**, though P2 deferred it and P5 lists it: R-P3-10
  makes it the place `events.jsonl` gets documented, and a new run-directory file with no written
  description is the gap that document exists to close.

---

## Verification (2026-10-31)

| check | result |
|---|---|
| `node --test tests/scripts/acceptance/phase-3.test.mjs` | 11 / 11 pass, 0 skipped |
| `node --test tests/scripts/*.test.mjs tests/scripts/acceptance/*.test.mjs` | 155 tests — 134 pass, 0 fail, 21 skipped (P4/P5 stubs) |
| `tests/scripts/forge-driver.test.mjs` (legacy) | 78 / 78 |
| `tests/scripts/contract.test.mjs` | 8 / 8 |
| `node tests/scripts/record-golden.mjs` | re-baselined once; diff is `events.jsonl` in the log list of each completed run |
| AC-P3-1..11 | all met — see `docs/todo/forge-driver-v2-tracker.md` |
| trail integrity | one line per printed action in all 7 golden scenarios; `status` adds none |
| state refusal | `next`/`status` on version-1 state exit 1 with path, found, required, escape; file byte-identical |
