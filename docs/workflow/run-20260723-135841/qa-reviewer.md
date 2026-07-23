```json
{
  "agent": "qa-reviewer",
  "ts": "2026-07-23T18:05:00Z",
  "status": "done",
  "certainty": "sure",
  "escalate": false,
  "escalate_to": null,
  "escalate_reason": null,
  "findings_path": "docs/workflow/run-20260723-135841/review-findings.md",
  "log_path": "docs/workflow/run-20260723-135841/qa-reviewer.md"
}
```

---

# qa-reviewer @ 2026-07-23T18:05:00Z

## did
- Re-review pass after the coder's third targeted fix (`coder.md`, this run, ts
  `2026-07-23T17:56:46Z`). Read `coder.md`, `plan.md`, and the sole file in `files_touched`
  (`scripts/forge-driver.mjs`, full 637 lines) in full.
- Read the prior `review-findings.md` in this run directory to confirm exactly which finding
  the coder was scoped to fix this round — the resume-question-loss bug previously flagged at
  old L440-467 (`doResume`'s `awaiting === 'user_response'` branch calling `askUser(state,
  state.gate, undefined)`, always producing the generic gate question instead of the specific
  concern shown pre-interruption) — and traced the fix by hand against the surrounding code:
  - New `GATE_HANDOFF_STAGE` lookup table (L108-113) maps the 4 narrative-concern gates
    (`plan_approval`, `coder_unsure`, `review_approval`, `testwriter_unsure`) to their
    originating stage's handoff filename.
  - New `resumeGateQuestion(runDir, gateName)` (L115-147) re-reads that handoff's JSON and
    rebuilds the question text. Compared each of its 4 `switch` cases line-by-line against the
    corresponding live question-building code in `processAfterPlanner` (L310-320),
    `processAfterCoder` (L335-338), `processAfterQaReviewer` (L354-358), and
    `processAfterTestWriter` (L370-373) — text is identical, including the `certainty=${value}`
    interpolation, em-dash formatting, and (for `plan_approval`/`review_approval` only) the
    `certainty !== 'sure'` gating on whether the concern suffix is appended at all.
  - `doResume`'s `awaiting === 'user_response'` branch (L510-513) now calls
    `resumeGateQuestion(runDir, state.gate)` and passes the result to `askUser`, instead of
    `undefined`.
  - Confirmed the five cap gates are correctly excluded from `GATE_HANDOFF_STAGE` (returns
    `undefined` → generic fallback, unchanged pre/post fix) — no regression there.
  - Surfaced one new (not-a-bug, informational) observation from this fix's own scope
    boundary: 3 of the 5 cap gates (`planner_escalation_cap`, `coder_fix_cap`,
    `testwriter_cap`) are each reachable via two different call sites with different question
    text (generic-on-user-bounce vs. dynamic-count/reason-on-agent-auto-escalate); since cap
    gates are intentionally out of scope for this fix, resuming mid-cap-gate always shows the
    generic variant now — a real but narrow, deliberately-deferred gap. Documented as an issue
    (low risk) so the test-writer asserts the current fallback-always behavior explicitly
    rather than assuming full 9-gate parity.
- Rewrote `review-findings.md` for this run: moved the resume-question-loss finding from
  "issues" into "verified fixed this pass" with updated line numbers, refreshed line numbers on
  the three still-open carried-forward issues (`ts` validation, non-importable ESM module, the
  unused `escalations` state keys), added the new dual-path cap-gate observation, and expanded
  the test-writer notes with concrete test scenarios for the new `resumeGateQuestion` code path
  (both `certainty` branches, concern-derivation precedence, malformed/missing handoff
  fallback, unknown-gate error path, cap-gate generic-always assertions). All other file
  sections (the 16 files not touched this round) carried forward verbatim.

## state
- files-touched: [docs/workflow/run-20260723-135841/review-findings.md]
- tests: n/a (no test suite in this repo; QA is manual code trace, per project convention)
- open-issues: none blocking. Remaining low-risk carried-forward items: unvalidated `ts` on a
  malformed `--run`/resume path, the driver's non-importability as an ESM module (subprocess-only
  testing required), unused `escalations['qa-reviewer']`/`['test-writer']` state keys
  (correct-by-design, not a bug), doc-accuracy nits in `bootstrap.md`/`README.md`, and the new
  dual-path cap-gate resume-text gap (3 of 5 cap gates lose their dynamic count/reason text on
  resume, always showing generic instead) — all explicitly out of scope for this fix instruction.

## why-handover
n/a — status is done, no escalation. The targeted fix is correct and complete: all four
narrative-concern gates reconstruct their exact live question text on resume, and all five cap
gates are unaffected/unchanged. No new issues introduced by the diff.

## next
test-writer: read `review-findings.md` first. Only `scripts/forge-driver.mjs` is flagged
`needs-deeper-look: true` — re-read it before writing tests, especially L108-147
(`GATE_HANDOFF_STAGE`/`resumeGateQuestion`) and L494-551 (`doResume`). All other files (the 16
previously-reviewed files) do not need a re-read; their notes-for-test-writer sections in
review-findings.md are sufficient. Priority tests: (1) resume mid-`coder_unsure`/mid-
`testwriter_unsure`/mid-`plan_approval`/mid-`review_approval` reconstructs the exact
certainty+concern question text for both the "certainty=sure" (no suffix, where applicable) and
"certainty=unsure/dont-know" (suffix present) cases; (2) resume mid any of the 5 cap gates always
renders the generic question, regardless of how the cap was originally reached; (3) resume with a
missing/malformed handoff file or an unrecognized `state.gate` value degrades gracefully
(generic fallback / `error` action respectively, no crash).
