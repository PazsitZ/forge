```json
{
  "agent": "test-writer",
  "ts": "2026-07-23T20:40:00Z",
  "status": "done",
  "certainty": "sure",
  "escalate": false,
  "escalate_to": null,
  "escalate_reason": null,
  "test_files": [
    "tests/scripts/test_forge-driver.mjs"
  ],
  "test_result": "pass",
  "log_path": "docs/workflow/run-20260723-135841/test-writer.md"
}
```

---

# test-writer @ 2026-07-23T20:40:00Z

## did
- Read `review-findings.md` (this run, re-review of the `doResume`/`user_response` fix pass),
  `coder.md` handoff, and `plan.md`. Only `scripts/forge-driver.mjs` is flagged
  `needs-deeper-look: true`; read it in full (636 lines). All other reviewed files
  (`scripts/prompts/*.md`, `commands/forge.md`, `bootstrap.md`, `README.md`, deleted
  `agents/dispatcher.md`) are `needs-deeper-look: false` and were not re-read, per instructions —
  their per-file "notes for test-writer" sections were used as-is to decide what to cover
  (mainly: template placeholder rendering, exercised indirectly through driver subprocess calls).
- Confirmed no test framework/`package.json` exists in the repo (by design, plan Out-of-scope).
  Followed the review's explicit recommendation: Node's built-in `node:test` +
  `node:assert/strict`, run via `node --test`, driving the driver **as a subprocess**
  (`node:child_process.spawnSync`) — the driver has no `import.meta.url` entry-point guard and no
  exports; `main()` runs unconditionally at module load and calls `process.exit()`, so importing
  it directly would kill the test process (confirmed in review-findings.md, L66-74).
- Wrote `tests/scripts/test_forge-driver.mjs` (mirrors `scripts/forge-driver.mjs` per the
  `tests/{module}/test_{filename}` convention), 81 tests covering:
  - CLI/argv boundary: unknown verb, missing `--args`/`--run`, missing state file, bare
    `--user-response` flag (no value) vs. explicit empty-string value (distinct error paths),
    missing `--user-response` while awaiting one, unrecognized gate response text, unknown gate
    recorded in state.
  - Mode detection (`doStart`): idea-first, doc-first (`.md` suffix and leading `/`, tested
    separately), and the "first match wins" ordering — an arg containing `/run-` **and** ending
    in `.md` resolves to resume, not doc-first (asserted via: no new run dir created, abort
    reason echoes the literal bogus path).
  - Full stage machine per plan.md R5's table: `processAfterPlanner/Coder/QaReviewer/TestWriter`
    and `processAfterDocsWriter`, including the `after_planner=='coder'` skip-gate path
    contrasted directly against the user-triggered Revise path (which correctly re-gates).
  - Escalation-cap arithmetic (R6): a full simulated Clarify loop proving the cap surfaces on the
    **3rd** re-entry, not the 4th; a shared-budget test proving one Clarify bounce + two Fix
    bounces exhaust `escalations.coder` and surface `coder_fix_cap` (matching the *triggering*
    context), not `coder_clarify_cap`.
  - The core fix under test — `doResume`'s `awaiting=='user_response'` branch — for all four
    narrative gates (`plan_approval`, `coder_unsure`, `review_approval`, `testwriter_unsure`),
    both certainty branches, using a **live-vs-resume comparison** (call `next` to reach the gate
    live, then call `start --args <same run dir>` to resume, and assert the two `question` strings
    are byte-for-byte identical) rather than hand-duplicating the driver's string-building logic.
  - `deriveConcern`'s three-way precedence (`why-handover` > `open-issues` unless literally
    "none" > fallback text), tested via the same live-vs-resume pattern.
  - Missing/malformed handoff at resume time falling back to `gate.genericQuestion` gracefully.
  - All five cap gates always rendering their generic question on resume (current, intended
    behavior per this fix's scope), plus a dedicated test locking in the known
    "dual-path cap gate" gap the review flagged as an informational (not-a-bug) observation:
    live dynamic auto-escalate text vs. generic-only resume text for the same gate.
  - Unknown/null `state.gate` on resume (`DriverError` → top-level catch → `error` action, exit 1)
    and the analogous but distinctly-worded `doNext`-path unknown-gate check.
  - Resume with state present: `agent_handoff` delegating to `doNext` when the handoff exists vs.
    re-rendering the identical pending `task_prompt` via `pending_template`/`pending_vars` when it
    doesn't; unexpected `awaiting` value.
  - Resume with state absent: scan order `test-writer.md > qa-reviewer.md > coder.md > planner.md`,
    the "no handoff logs at all" abort, and a malformed most-advanced handoff producing an error.
  - The flagged-but-inert `ts`-regex finding (L494-497): one test locking in correct extraction
    when the path matches `run-YYYYMMDD-HHMMSS`, one locking in the empty-string fallback when it
    doesn't (regression lock only, not a fix — out of scope for test-writer).
  - Template placeholder rendering spot checks: no leftover `{placeholder}` tokens for the vars
    each call site supplies (including empty-follow-up cases for `{correction}`/`{instruction}`
    rendering as empty string, not the literal text "undefined"), and the intentional exception —
    `docs-writer.md`'s `{changelog-dir}` — confirmed to survive un-rendered since the driver never
    supplies that var (matches the `docs-writer.md` review note).
- Fixed test-infrastructure issues found while running the suite (all on the test side, no source
  bugs found): (1) `assertNoRawPlaceholders` was flagging `{workflow-dir}` as a leftover in
  idea-first/doc-first task prompts — that token is a *bootstrap-time* placeholder baked into
  `WORKFLOW_DIR`, correctly left un-rendered by the driver pre-bootstrap; added it to the allow
  list for those two tests only. (2) Several "resume via `start --args <dir>`" tests used a temp
  dir prefix that didn't contain `/run-`, so `doStart`'s mode detection picked idea/doc-first
  instead of resume; changed the default `freshDir()` prefix to `run-` (mode detection only
  requires the substring `/run-`, so `mkdtempSync`'s random alphanumeric suffix never collides
  with resume's stricter internal `ts`-extraction regex, keeping the two ts-extraction tests
  meaningful).
- Ran `node --test tests/scripts/test_forge-driver.mjs`: **81/81 pass**, 0 fail.
- No integration tests written (plan's scope note + review's own recommendation: pure Node
  built-ins, no external services involved — everything is local filesystem + subprocess).

## state
- files-touched: `tests/scripts/test_forge-driver.mjs` (new file only; no source file modified —
  confirmed via `git status` before and after: only `tests/` is newly added by this pass).
- tests: pass (81/81, `node --test tests/scripts/test_forge-driver.mjs`)
- open-issues: none. No source bugs found. The review's two carried-forward "issues" (unvalidated
  `ts` on malformed `--run`; non-importable driver module requiring subprocess-only testing) are
  both informational/low-risk per the review itself, not defects — both are covered by
  regression-lock tests (subprocess-only testing was a testing *constraint*, satisfied by
  construction) rather than escalated as bugs.

## why-handover
n/a — status is done, no escalation.

## next
qa-reviewer / coder: no action required. If a future change touches
`scripts/forge-driver.mjs`, re-run `node --test tests/scripts/test_forge-driver.mjs` — the suite
exercises the full stage machine, all 9 gates (including all 5 cap gates and both resume paths),
and should catch regressions in routing, escalation-cap arithmetic, or resume-question parity
before they reach review.
