# Forge v2 Phase 1 — The Driver Never Dies

## Context

Phase 0 moved vocabulary into one contract and split the driver into modules, with golden
transcripts pinned before any change. Phase 1 changes behavior, and the change it makes is narrow:
a run cannot be killed by anything a language model or a host can do.

Before this phase the driver treated a protocol mistake as a fatal one. A handoff written without a
fenced JSON block — the shape `agents/planner.md` actually tells the agent to write — returned
`{"action":"error"}` and ended the run (F17). A handoff missing, unparsable, or written by the
wrong stage: same. An `ask_user` answer that matched no option: `error`. A `next` call issued
without an answer: `error`. Mode was read off the shape of a string, so `--args docs/tido/widget.md`
(a typo) started a full planner run against a file that did not exist. In a nightly, unattended
pipeline each of these was a dead run at 03:00 with nobody to answer the gate.

The rule the phase implements is D3 from `docs/todo/forge-driver-v2-design.md`: an action the driver
cannot use is a conversation with the agent, not a dead run. Every failure either re-invokes the same
stage with the defect named, or asks the user one clear question. `error` is reserved for damage the
driver genuinely cannot recover from — a corrupt state file, or a `--run` path with no state at all.

---

## What changes

### `scripts/forge/handoff.mjs` *(modified)*

`parseHandoff(path)` replaces the fenced-block-only reader. It accepts three shapes and reports which
one it found: a bare JSON object followed by `---` (the canonical form, `FORM.BARE`), a fenced block
before the divider (`FORM.FENCED_BEFORE_DIVIDER`, master's template text), and a fenced block anywhere
(`FORM.FENCED_ANYWHERE`, the pre-v2 shape). The brace scan tracks strings and escapes, so a `{` or `}`
inside a value does not end it early. It never throws: an unreadable file, a file with no JSON, and a
file whose JSON is broken each return `{ok: false, error}` naming the file.

`validateHandoff(payload, stage)` returns `{ok, defects, normalized}`. Field requirements come from the
contract tables, which come from `agents/*.md`. `test_result` folds `PASSED`/`passed`/`ok` to `pass`
(SC-test-1). A missing `certainty` normalises to `unsure` so the stage gate opens rather than the
pipeline advancing on unstated confidence; `certainty: "maybe"` is a defect, because silently reading
it as `sure` would be worse. `agent` naming another stage is a defect that names both the writer and
the stage read for.

`fingerprint(path)` returns `size:sha256[0:16]`. Content, not mtime: an artifact from a previous round
is identical to itself, and mtime moves when nothing meaningful changed.

### `scripts/forge/interpret.mjs` *(new)*

`answer(text, options, freeText)` resolves a human reply to one of a gate's options in five passes:
exact label, unique prefix, ordinal (`2`), keyword (`looks good` → Approve, `abort` → Abort), then
free text. A free-text answer takes the gate's declared rework branch — `plan_approval` → Revise,
`coder_unsure` → Clarify, `review_approval` → Fix — and every judgment call is reported in the emitted
action's `interpretation` field, so a misread is visible before the next agent runs.

### `scripts/forge/machine.mjs` *(modified)*

The recovery ladder (D3), from cheapest rung to dearest:

| Condition | Response |
| --- | --- |
| expected handoff absent | re-invoke the same stage, correction block names the missing file |
| handoff fingerprint unchanged since invoke | re-invoke: it is the artifact the last round already consumed |
| handoff unparsable | re-invoke with the parse error |
| payload fails validation | re-invoke with each defect listed |
| 3 attempts on one stage (`RETRY_CAP`) | `ask_user` `agent_output_invalid`: Retry / Proceed anyway / Abort |
| host slipped (no answer, answer where a handoff is due) | re-emit the pending action byte-identically + `note` |
| same slip again | `wait` — state untouched, no ledger entry |

`invokeAgent` records the handoff fingerprint and appends the `## Correction required` block. Answering
`Proceed anyway` routes on `state.last_payload`, the best payload seen: the human outranks the
contract.

### `scripts/forge/run.mjs` *(modified)*

`detectMode` asks the filesystem, not the string: existing directory → resume; existing `.md` →
doc-first; a path-shaped argument that does not exist → the `mode_ambiguous` question, and **no run
directory is created**; anything else → idea-first. Run-directory creation now happens after the mode
decision. An answer of "treat it as an idea" is recorded as `idea-first`, never as `ambiguous`.

`doNext` runs the ladder through `acceptHandoffOrReject` and routes only on handoffs that pass. Fatal
errors for protocol slips are gone.

### `scripts/forge/state.mjs`, `scripts/forge-driver.mjs` *(modified)*

`saveState` writes `.forge-state.json.tmp` in the run directory and renames: a reader sees old bytes or
new bytes, never a mixture; the failure path unlinks the temp file. A corrupt state file produces a
one-line `error` naming both the file and the run directory.

State gains `invocations`, `retries`, `repeat_count`, `pending_action`, `pending_correction`,
`last_defects`, `last_payload`.

The entry point reads the answer from **stdin** first and `--user-response` second, so a reply
containing quotes, backticks, `$()` or newlines arrives byte-for-byte and never reaches a shell. A
flag with no value parses to the boolean `true` and is treated as *no answer*, not as the word "true".

### `scripts/forge/contract.mjs`, `gates.mjs` *(modified)*

Added: `ACTIONS.WAIT`, `RETRY_CAP`, `CORRECTION_HEADING`, `GATE_ID.agent_output_invalid`, the
out-of-state `AMBIGUITY_GATE`, `STAGE_DEFAULT_TEMPLATE`, and a `free_text` branch on each stage gate.
`COMMON_HANDOFF_FIELDS` split into required (`agent`, `ts`, `status`, `certainty`, `log_path`) and
conditional (`escalate`, `escalate_to`, `escalate_reason`) — master's own template shows the escalate
trio as `null` in a healthy handoff, so requiring non-null would reject every good payload.
`gates.mjs` lost `matchOption`, superseded by `interpret.mjs`.

### `commands/forge.md` *(modified)*

The host contract now pipes answers on stdin, documents `wait` (show it, do not poll), and tells the
executor what `note` and `interpretation` mean: show them, do not argue with them, do not fix them.

---

## Tests

`tests/scripts/acceptance/phase-1.test.mjs` — 14 scenarios, one per AC, none skipped.
`p1_no_fatal_protocol` enumerates ten slips (no handoff, answer where a handoff is due, no stdin,
empty stdin, whitespace stdin, unmatchable answer at a cap gate, answer after `done`, handoff with no
JSON, `start` on a non-existent path, a non-answer at `mode_ambiguous`) and asserts that not one
returns `error` or exit 1.

Ten legacy tests pinned the old fatal behavior and were deleted or rewritten in the same commit as the
AC that replaced them: the four gate-answer slips collapsed into one never-dies test; missing and
unparsable handoffs now assert recovery; three string-heuristic mode tests now create the files they
name. One shared-budget fixture was rewritten because it rewrote `coder.md` with byte-identical
content — the exact stale-artifact case AC-P1-5 exists to catch, previously accepted as fresh work.

Full suite: **107 pass / 0 fail / 47 skipped** (P2–P5 stubs). Golden parity: `ideal.jsonl` is
byte-identical to the P0 baseline; the other four transcripts differ only in the `done` summary's file
list, which follows the fixture payloads.

## Deliberately unchanged

- Stage routing, escalation budgets, and the gate set: P2 and P3.
- `parseArgv` and the CLI surface (`--run`, no `resume` verb): moved verbatim since P0.
- `error` for a state file that is corrupt, or for `--run` on a directory with no state: the driver
  cannot know which run was meant. D3 keeps `error` for the unrecoverable, which is what makes it
  meaningful when it appears.

## Still open

- `docs_sync` and per-stage validators (P2).
- The `escalations` map and `invocations` now count overlapping things; P3's event log replaces the
  ad-hoc tallies.
- `mode_ambiguous` has no state to live in, so answering it means re-running `start`. A host that
  forgets gets the question again, not an error.
