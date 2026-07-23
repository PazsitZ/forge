# review-findings @ 2026-07-23T18:05:00Z

## summary
overall: issues-found
files-reviewed: [scripts/forge-driver.mjs, scripts/prompts/docs-writer.md, scripts/prompts/planner-idea-first.md, scripts/prompts/planner-doc-first.md, scripts/prompts/planner-escalation.md, scripts/prompts/planner-revise.md, scripts/prompts/coder-implement.md, scripts/prompts/coder-clarify.md, scripts/prompts/coder-fix-review.md, scripts/prompts/coder-fix-user.md, scripts/prompts/coder-fix-testbug.md, scripts/prompts/qa-reviewer.md, scripts/prompts/test-writer.md, agents/dispatcher.md (deletion verified), commands/forge.md, bootstrap.md, README.md]

Re-review after the coder's third targeted fix pass (`coder.md`, this run, ts
`2026-07-23T17:56:46Z`). `files_touched` for this pass is `scripts/forge-driver.mjs` only. The
one issue this iteration was scoped to fix is correctly fixed:

1. `doResume`'s `awaiting === 'user_response'` branch (previously flagged in the prior
   review-findings round at old L440-467) now calls a new `resumeGateQuestion(runDir, gateName)`
   helper (current file: L115-147) — backed by a `GATE_HANDOFF_STAGE` lookup table (current file:
   L108-113: `plan_approval`→`planner`, `coder_unsure`→`coder`, `review_approval`→`qa-reviewer`,
   `testwriter_unsure`→`test-writer`) — instead of the old `askUser(state, state.gate,
   undefined)`. For each of the four narrative-concern gates, `resumeGateQuestion` re-reads the
   originating stage's handoff JSON (via `readHandoffJson`) and rebuilds the exact same question
   string that `processAfterPlanner` / `processAfterCoder` / `processAfterQaReviewer` /
   `processAfterTestWriter` build live — same literal prefix text, same `certainty=${value}`
   interpolation, same em-dash-joined concern text (from `deriveConcernFromHandoff` /
   `deriveConcern`'s `why-handover` → `open-issues` → fallback precedence), and — for
   `plan_approval`/`review_approval` only — the same `handoff.certainty !== 'sure'` gating on
   whether the "Note: ..." suffix is appended at all. Verified by direct line-by-line comparison
   of `resumeGateQuestion`'s four `switch` cases (L125-146) against the four `processAfterX`
   question-building blocks (L310-320, L335-338, L354-358, L370-373) — the strings are identical.
   For any other gate (the five cap gates), `resumeGateQuestion` returns `undefined` (its guard
   clause at L117 returns early since those gate names aren't in `GATE_HANDOFF_STAGE`) and
   `askUser` falls back to `gate.genericQuestion`, unchanged from before this fix.

Everything else in `scripts/forge-driver.mjs` and the other 15 previously-reviewed files is
unchanged from the prior review pass in this run directory (this pass touched only
`scripts/forge-driver.mjs`, and within it only the `doResume`/`awaiting=='user_response'` branch
plus the two new helpers `GATE_HANDOFF_STAGE`/`resumeGateQuestion`); those findings are carried
forward below unmodified except where line numbers shifted due to the ~40 new lines, and one new
observation surfaced by this fix's own scope boundary (see the dual-path cap-gate note below). Not
escalating — no fundamentally-incorrect behavior found.

## per-file

### scripts/forge-driver.mjs
status: issues
needs-deeper-look: true

**verified fixed this pass:**
- `doResume`'s `awaiting === 'user_response'` branch (L510-513) now computes `question =
  resumeGateQuestion(runDir, state.gate)` and passes it into `askUser(state, state.gate,
  question)`. Confirmed the four narrative gates (`plan_approval`, `coder_unsure`,
  `review_approval`, `testwriter_unsure`) reconstruct their exact live question text, and the five
  cap gates (`plan_revise_cap`, `planner_escalation_cap`, `coder_clarify_cap`, `coder_fix_cap`,
  `testwriter_cap`) are correctly excluded and still fall back to `gate.genericQuestion` on
  resume, matching pre-fix behavior for those five (no regression).
- (Carried from the prior round, still stable, no regression from this pass): `coder_unsure`'s
  "Clarify" branch and the `coder_clarify_cap` gate (option → `qa-reviewer.md`, not
  `test-writer.md`) — unaffected by this pass's changes, spot-checked, still correct.

**issues** (carried forward — none in scope for this fix pass):
- L494-497 (`doResume`): `ts` is derived via `runDir.match(/run-(\d{8}-\d{6})/)`, falling back to
  `''` if the run-dir path doesn't match the expected `run-YYYYMMDD-HHMMSS` pattern. When
  `loadState` finds no existing `.forge-state.json` (the handoff-scan branch, L524-550), this
  empty `ts` is baked directly into the freshly-seeded state via `seedState(ts, ...)` and would
  later render as an empty `{ts}` token in any re-rendered prompt template that uses it. No
  template currently interpolates `{ts}` (all reviewed templates only use `{run_dir}` and their
  own stage-specific vars), so this is inert today, but it's an unvalidated input worth a test.
  Risk: low. Not reachable via normal `start`-created run dirs (those always embed a valid
  timestamp) — only via a malformed `--run`/resume `--args` value.
- L612-636 (module has no `import.meta.url === entry-point`-style guard, and no function is
  `export`ed): `main()` (L612-629) runs unconditionally at module load via the bottom-of-file
  `try { main(); } catch (e) { ... }` (L631-636), and calls `process.exit()`. Practical
  consequence: **do not `import` this module** to unit-test internals directly — doing so executes
  `main()` immediately, parses the test runner's own `process.argv`, most likely hits `unknown
  verb`, and calls `process.exit(1)`, killing the test process. Not a plan violation (R1 only
  specifies a CLI contract), but it means **all tests must drive the script as a subprocess**
  (`node:child_process` `execFileSync`/`spawnSync` against temp dirs as `--run`/`--args` targets),
  asserting on parsed stdout JSON + resulting `.forge-state.json` / rendered `task_prompt` content.
- L461 (`seedState`): `state.escalations['qa-reviewer']` and `state.escalations['test-writer']`
  exist in the state shape (per plan R7's example) but are never incremented anywhere in the file
  — correct per plan R5 (only `planner` and `coder` counters are ever bumped; qa-reviewer/coder
  loops share the `coder` counter, test-writer/coder loops also share the `coder` counter).
  Flagging so the test-writer doesn't go looking for a code path that touches these two keys.
- New observation (informational, surfaced by this fix's own scope boundary — not a bug, not
  newly introduced, just newly visible now that 4 of 9 gates have exact resume parity): three of
  the five cap gates (`planner_escalation_cap`, `coder_fix_cap`, `testwriter_cap`) are each reached
  from **two different call sites** with different question text — a "generic" call site inside
  the parent gate's own `handle()` (e.g. `GATES.coder_unsure.handle` →
  `askUser(state, 'planner_escalation_cap')`, no 3rd arg, reached on a **user** Clarify/Fix bounce
  hitting the cap) vs. a "dynamic" call site inside `processAfterCoder` /
  `processAfterQaReviewer` / `processAfterTestWriter` (e.g. `askUser(state,
  'planner_escalation_cap', \`The coder has escalated to the planner ${count} times over:
  ${reason}...\`)`, reached on an **agent's own handoff** auto-escalating into the cap). Because
  `GATE_HANDOFF_STAGE` intentionally excludes all 5 cap gates, resuming mid-cap-gate **always**
  shows the generic text now, even when the original (pre-interruption) question was the dynamic
  count/reason variant. This is a real, narrow behavioral gap on resume for these 3 dual-path cap
  gates, but reconstructing it would require adding a "how this cap was reached" marker to the
  state schema — a design question for a future pass, correctly out of scope for this fix
  instruction (which was explicitly limited to the four pure-narrative gates). The other two cap
  gates (`plan_revise_cap`, `coder_clarify_cap`) are single-call-site/generic-always even in the
  live flow, so resume parity for those two is exact with no gap. Flagging so the test-writer
  asserts the *current* (fallback-to-generic-always) behavior for all 5 cap gates explicitly,
  rather than assuming full text parity across all 9 gates.

**notes for test-writer**:
- Core fix under test (this pass): `doResume` when `state.awaiting == 'user_response'` for the 4
  narrative-concern gates (`plan_approval`, `coder_unsure`, `review_approval`,
  `testwriter_unsure`). For each: seed a `run-<ts>/` dir with the relevant stage's handoff file
  (`planner.md` / `coder.md` / `qa-reviewer.md` / `test-writer.md`) containing a fenced ```json
  front-matter block with a given `certainty` value plus a `## why-handover` narrative section (or
  an `- open-issues:` field, to test the fallback precedence), and a `.forge-state.json` with
  `awaiting: "user_response"`, `gate: "<gate>"`. Invoke resume (mode is detected via
  `argsRaw.includes('/run-')` in `doStart`, which delegates to `doResume`). Assert the returned
  `question` field is byte-for-byte identical to what `processAfterPlanner` / `processAfterCoder`
  / `processAfterQaReviewer` / `processAfterTestWriter` would have produced live for the same
  handoff content — including the em-dash (`—`) formatting and the `certainty=<value>`
  interpolation.
- Cover both `certainty` branches per narrative gate: `certainty: "sure"` → no "Note:"/concern
  suffix appended for `plan_approval`/`review_approval` (suffix is gated behind
  `handoff.certainty !== 'sure'` for these two only); `certainty: "unsure"` or `"dont-know"` →
  suffix present with the derived concern text. `coder_unsure`/`testwriter_unsure` always include
  the concern text with no such gating (mirrors `processAfterCoder`/`processAfterTestWriter` —
  confirm this asymmetry between the two gate pairs is preserved, not accidentally unified).
- Concern-text derivation precedence (`deriveConcern`, L91-97): prefers the `## why-handover`
  section body; falls back to the `- open-issues:` field only if `why-handover` is empty AND
  `open-issues` isn't literally "none" (case-insensitive); falls back to `'no further detail
  provided'` if neither is present. Test all three branches feeding into a resumed `coder_unsure`
  or `testwriter_unsure` question.
- Missing/malformed handoff at resume time: if the stage's handoff `.md` file is absent, or has no
  parseable JSON front-matter, `resumeGateQuestion`'s internal try/catch (L118-123) returns
  `undefined` → `askUser` falls back to `gate.genericQuestion`. Assert graceful fallback (no throw,
  no crash), not just the happy path.
- Cap-gate resume (5 gates): assert `plan_revise_cap`, `planner_escalation_cap`,
  `coder_clarify_cap`, `coder_fix_cap`, `testwriter_cap` all render `gate.genericQuestion`
  unconditionally on resume — this is current, intended behavior per the scope of this fix (see
  the dual-path cap-gate issue note above), not a gap to "fix" as part of writing these tests.
- Unknown/null `state.gate` on resume with `awaiting=='user_response'`: `GATE_HANDOFF_STAGE[gate]`
  is `undefined` → `resumeGateQuestion` returns `undefined` → `askUser(state, gate, undefined)` →
  `GATES[gate]` lookup fails → throws `DriverError` → caught by the top-level `try/catch` in
  `main()` → stdout is `{"action":"error","error":'unknown gate "..."'}` with exit code 1. Worth
  one test for this corrupted-state path (subprocess exit code + stdout JSON shape).
- Core logic to cover more broadly (carried forward, still applicable): `parseArgv` (bare flags
  vs `--flag value`, `--user-response` with an empty-string value should still count as
  "provided"), the three-way mode-detection branch in `doStart` (`/run-` substring → resume; `.md`
  suffix or leading `/` → doc-first; else idea-first — check ordering, e.g. an idea-first arg that
  happens to contain `/run-` as a substring should resolve to resume per "first match wins"),
  `matchOption`'s prefix-matching (longest-option-first sort, case-insensitivity, stripping a
  leading `: . - ` separator plus whitespace from the typed follow-up text), and the full stage
  machine (`processAfterPlanner/Coder/QaReviewer/TestWriter/DocsWriter`) including every branch in
  the table in `plan.md` R5.
- Escalation-cap arithmetic: verify the "bump-then-check-`<3`" pattern surfaces `ask_user` on the
  **3rd** re-entry attempt (not the 4th) for **all five** cap gates. For `coder_clarify_cap`:
  three consecutive Clarify responses at `coder_unsure` should bump `escalations.coder` 1→2→3,
  with the 3rd producing `ask_user`/`coder_clarify_cap` (not a 4th `invoke_agent`), and that gate's
  "Proceed anyway" must invoke `qa-reviewer.md` (assert `action.agent === 'qa-reviewer'`, not
  `test-writer`).
- Shared-budget test: `coder_clarify_cap`, `coder_fix_cap`, and `testwriter_cap` all bump the same
  `escalations.coder` counter — a mixed sequence (e.g. one Clarify bounce at `coder_unsure` + two
  Fix bounces at `review_approval`) should together exhaust the cap and surface whichever cap gate
  corresponds to the *triggering* context — confirm the driver picks the cap gate matching the
  current call site, not a stale one.
- Explicitly test the "coder escalates to planner → skip the plan-approval gate on return" path
  (`state.after_planner`): after `planner-escalation.md` completes, the driver goes straight back
  to `coder-implement.md` **without** re-checking the planner's own certainty on that return leg —
  this is a literal reading of R5's coder-row parenthetical, not a bug, but easy to regress.
  Contrast with the *user*-triggered `Revise` path at `plan_approval`, which correctly returns to
  the same `plan_approval` gate for re-approval instead of skipping it.
- Test malformed/missing-field handoffs in the `doNext`/`awaiting=='agent_handoff'` path
  (distinct from the resume-path fallback noted above): a handoff JSON missing `certainty` should
  be treated as "not sure" (fails the `!== 'sure'` check → `ask_user`), a handoff `.md` with no
  fenced ```json block or unparsable JSON should produce an `error` action, and `next` without
  `--user-response` while `awaiting === 'user_response'` should also error.
- Test the two resume shapes separately: (a) state file present — sub-cases `awaiting:
  agent_handoff` with the handoff file present (delegates to `doNext`) vs. still-missing (must
  re-render the *identical* `task_prompt` via `reRenderPendingInvoke`'s `pending_template`/
  `pending_vars`), and `awaiting: user_response` (this pass's fix, covered above); (b) state file
  absent — scan order `test-writer.md → qa-reviewer.md → coder.md → planner.md`, and the "no
  handoff logs at all" → `abort` case.
- Test that every `invoke_agent` action's `task_prompt` has no leftover `{placeholder}` tokens for
  the vars each call site actually supplies (cross-reference against each template file's
  placeholders — these matched for all 13 templates as of the prior round; re-check still holds
  since templates weren't touched this pass).
- No test framework/`package.json` exists in this repo (by design — plan Out-of-scope: no
  `package.json`, no npm deps). Recommend Node's built-in `node:test` + `node:assert/strict`, run
  via `node --test`, consistent with the "Node built-ins only" constraint the driver itself
  follows, and consistent with the subprocess-only testing constraint noted above.

### scripts/prompts/docs-writer.md
status: clean
needs-deeper-look: false

Not touched this pass. Carried forward from the prior review round: previously flagged issue
(changelog instruction wrongly implied "to the run directory") was fixed in the prior pass — text
reads "...Write the changelog to `{changelog-dir}` and your handoff log to the run directory."

**notes for test-writer**:
- Good candidate for a template-rendering test: render this template with a sample `{run_dir}`
  and assert (a) `{changelog-dir}` appears un-rendered as a literal token in the output (the
  driver's `invokeAgent` call site for docs-writer passes no `changelog-dir` var, so
  `renderTemplate` must not touch it), and (b) the rendered text does not claim the changelog is
  written to the run directory.

### scripts/prompts/planner-idea-first.md
status: clean
needs-deeper-look: false

Not touched this pass.

**notes for test-writer**:
- Placeholders used: `{args}`, `{run_dir}` — both always supplied by `invokeAgent`'s default
  vars. Render with sample values and confirm no leftover tokens.

### scripts/prompts/planner-doc-first.md
status: clean
needs-deeper-look: false

Not touched this pass.

**notes for test-writer**:
- Placeholders used: `{args}`, `{run_dir}` — same as idea-first; test doc-first mode selects
  this template (vs. idea-first) based on `doStart`'s mode detection.

### scripts/prompts/planner-escalation.md
status: clean
needs-deeper-look: false

Not touched this pass.

**notes for test-writer**:
- Placeholders used: `{escalate_reason}`, `{run_dir}`. Two call sites supply `escalate_reason`
  differently — `processAfterCoder`'s auto-escalate path reads the handoff's JSON
  `escalate_reason` field directly; `coder_unsure`'s "Go back to planner" path derives it from
  the coder's narrative (`why-handover`/`open-issues`) via `deriveConcernFromHandoff`. Test both
  paths render sensible non-empty text.

### scripts/prompts/planner-revise.md
status: clean
needs-deeper-look: false

Not touched this pass.

**notes for test-writer**:
- Placeholders used: `{correction}`, `{run_dir}`. `{correction}` comes from the typed follow-up
  at the `plan_approval` gate's "Revise" option — test with empty follow-up (user picks Revise
  but types nothing) to confirm it renders as an empty string, not literal `undefined`.

### scripts/prompts/coder-implement.md
status: clean
needs-deeper-look: false

Not touched this pass.

**notes for test-writer**:
- Placeholders used: `{run_dir}` only. Reached from `plan_approval`'s "Approve",
  `plan_revise_cap`'s "Proceed anyway", and directly after a planner-escalation return
  (`state.after_planner === 'coder'`) — three distinct call sites render the exact same template
  with empty extra vars; confirm all three produce identical output.

### scripts/prompts/coder-clarify.md
status: clean
needs-deeper-look: false

Not touched this pass.

**notes for test-writer**:
- Placeholders used: `{clarification}`, `{run_dir}`. This path has a fully capped loop
  (`coder_clarify_cap`, fixed in the prior round) — a test exercising Clarify should also assert
  the escalation-cap behavior described in the forge-driver.mjs notes above.

### scripts/prompts/coder-fix-review.md
status: clean
needs-deeper-look: false

Not touched this pass.

**notes for test-writer**:
- Placeholders used: `{run_dir}` only. Invoked from `processAfterQaReviewer`'s auto-escalate
  branch (`status==escalate, escalate_to==coder`).

### scripts/prompts/coder-fix-user.md
status: clean
needs-deeper-look: false

Not touched this pass.

**notes for test-writer**:
- Placeholders used: `{instruction}`, `{run_dir}`. `{instruction}` comes from the typed
  follow-up at `review_approval`'s "Fix" option — same empty-follow-up edge case as
  planner-revise.md.

### scripts/prompts/coder-fix-testbug.md
status: clean
needs-deeper-look: false

Not touched this pass.

**notes for test-writer**:
- Placeholders used: `{escalate_reason}`, `{run_dir}`. Two call sites: `processAfterTestWriter`
  (uses `handoff.escalate_reason` if present, else derives from narrative) and
  `testwriter_unsure`'s "Fix issue" (always derives from narrative). Confirm the explicit "Do
  not modify test files" instruction in the template survives verbatim in the rendered
  `task_prompt`.

### scripts/prompts/qa-reviewer.md
status: clean
needs-deeper-look: false

Not touched this pass.

**notes for test-writer**:
- Placeholders used: `{run_dir}` only. Invoked from four call sites (`processAfterCoder`'s
  normal-completion path, `planner_escalation_cap`'s "Proceed anyway", `coder_unsure`'s "Proceed
  anyway", and `coder_clarify_cap`'s "Proceed anyway") — confirm all four render identically.

### scripts/prompts/test-writer.md
status: clean
needs-deeper-look: false

Not touched this pass.

**notes for test-writer**:
- Placeholders used: `{run_dir}` only. Invoked from `review_approval`'s "Approve" and
  `coder_fix_cap`'s "Proceed anyway".

### agents/dispatcher.md
status: clean (deletion verified)
needs-deeper-look: false

Not touched this pass.

**notes for test-writer**:
- Confirmed the file no longer exists on disk (as of the prior round). No test needed for this
  file itself; a smoke check that nothing under `scripts/` or `commands/forge.md` still
  references `agents/dispatcher.md` or a "dispatcher" subagent is worthwhile but not a runtime
  unit test.

### commands/forge.md
status: clean
needs-deeper-look: false

Not touched this pass.

**notes for test-writer**:
- Pure orchestration prose interpreted by the host LLM — not independently unit-testable.
  Contains no `allowed-tools` frontmatter field (per R9) and no stage/dispatcher prose. The
  behaviors it describes (invoke driver, branch on `action`, invoke named subagent verbatim) are
  exercised indirectly through the forge-driver.mjs tests.

### bootstrap.md
status: issues
needs-deeper-look: false

Not touched this pass.

**issues** (pre-existing, unrelated to this fix pass, carried forward, low-risk):
- `{workflow-dir}`'s "Used in" list includes `scripts/prompts/*.md`, but none of the 13 prompt
  templates contain the literal `{workflow-dir}` token — they all use the driver-resolved
  `{run_dir}` runtime token instead. Risk: low, doc-accuracy only.
- `{driver-script}`'s "Used in" list includes `scripts/forge-driver.mjs`, but the driver file
  itself never contains the literal `{driver-script}` token (only `commands/forge.md` does).
  Risk: low, doc-accuracy only.

**notes for test-writer**:
- Prose/guide file, not independently testable. No action needed beyond awareness that the
  "Used in" claims above are slightly over-broad (harmless, not blocking).

### README.md
status: issues
needs-deeper-look: false

Not touched this pass.

**issues** (pre-existing, unrelated to this fix pass, carried forward, low-risk):
- L11 still reads "Configurable for any project via five placeholders", but the Placeholders
  table now lists six rows (after the R12 `{driver-script}` addition). Off-by-one, doc-accuracy
  only.
- Pre-existing, not introduced by the script-driven-orchestrator work: the Placeholders table
  includes `{storage-write-helper}` and `{isolation-key}`, neither of which has a corresponding
  section in `bootstrap.md` or appears in any agent/driver/prompt file reviewed here. Stale
  content, out of scope to fix here.

**notes for test-writer**:
- Prose file, not independently testable.
