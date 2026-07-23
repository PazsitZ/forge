```json
{
  "agent": "coder",
  "ts": "2026-07-23T17:56:46Z",
  "status": "done",
  "certainty": "sure",
  "escalate": false,
  "escalate_to": null,
  "escalate_reason": null,
  "files_touched": [
    "scripts/forge-driver.mjs"
  ],
  "log_path": "docs/workflow/run-20260723-135841/coder.md"
}
```

---

# coder @ 2026-07-23T17:56:46Z

## did
- `scripts/forge-driver.mjs` — fixed `doResume`'s `awaiting === 'user_response'` branch (review
  finding, L440-467 in the prior pass): it previously called `askUser(state, state.gate,
  undefined)`, which always falls back to the gate's generic boilerplate question, losing the
  specific narrative concern (e.g. "The coder finished with certainty=unsure. <why-handover
  text>...") that was shown before the interruption. Added a `GATE_HANDOFF_STAGE` lookup table
  (`plan_approval` → `planner`, `coder_unsure` → `coder`, `review_approval` → `qa-reviewer`,
  `testwriter_unsure` → `test-writer` — the four gates whose originating `processAfterX`
  function builds a narrative-derived question via `deriveConcernFromHandoff`) and a new
  `resumeGateQuestion(runDir, gateName)` helper that re-reads the relevant stage's handoff JSON
  and reconstructs the exact same question text `processAfterPlanner` /
  `processAfterCoder` / `processAfterQaReviewer` / `processAfterTestWriter` would have produced
  originally (including the `certainty` field and the `deriveConcernFromHandoff`-derived
  concern text, and — for `plan_approval`/`review_approval` — only including the concern note
  when `handoff.certainty !== 'sure'`, matching the original conditional). `doResume` now calls
  `resumeGateQuestion(runDir, state.gate)` and passes the result into `askUser` instead of
  `undefined`. For any other gate (the five cap gates — `plan_revise_cap`,
  `planner_escalation_cap`, `coder_clarify_cap`, `coder_fix_cap`, `testwriter_cap` — none of
  which build their question purely from handoff narrative; some are already generic-by-design
  even in the live path, others depend on counts/`escalate_reason` fields plus the *path taken*
  to reach them, which isn't reconstructible from state alone), `resumeGateQuestion` returns
  `undefined` and `askUser` falls back to `gate.genericQuestion`, exactly as before — unchanged,
  matching the fix instruction's scope (only the four narrative-concern gates were in scope; the
  review finding's "risk: low — gate options and downstream routing are unaffected" holds for
  the cap gates too since their `options`/routing were never touched).
- No other files modified. Per the fix instruction, the `bootstrap.md`/`README.md` doc nits
  from the review findings were explicitly left as-is.

## state
- files-touched: `scripts/forge-driver.mjs`
- tests: not-run (no automated test suite in this repo, per plan's out-of-scope). Manually
  verified via `node --check` (syntax) and a live run: seeded a scratch `run-<ts>/` dir with a
  `coder.md` handoff (`certainty: "unsure"`, `## why-handover` = "Unsure whether the retry logic
  handles the edge case correctly.") and a `.forge-state.json` with `awaiting: "user_response"`,
  `gate: "coder_unsure"`, `current_stage: "coder"`. Running
  `node scripts/forge-driver.mjs start --args "<run_dir>"` (resume path) now returns
  `question: "The coder finished with certainty=unsure. Unsure whether the retry logic handles
  the edge case correctly. How would you like to proceed?"` — the specific concern is restored,
  matching what would have been shown pre-interruption — instead of the old generic "The coder
  finished without full certainty. How would you like to proceed?". Also verified a cap gate
  (`coder_fix_cap`) on the same resume path still renders its unchanged generic text, confirming
  no regression to the five cap gates.
- open-issues: none blocking, none introduced. The remaining review findings not in scope for
  this instruction (unvalidated `ts` on malformed `--run` in `doResume`; the non-importable
  driver module — no `export`/entry-point guard — meaning tests must drive it as a subprocess;
  the `bootstrap.md`/README.md doc nits) are unchanged and untouched, as instructed.

## why-handover
n/a — status is done, no escalation.

## next
qa-reviewer/test-writer (whoever picks this up next): re-verify the `doResume` /
`awaiting=='user_response'` resume path for all four narrative-concern gates (`plan_approval`,
`coder_unsure`, `review_approval`, `testwriter_unsure`) reconstructs the exact concern text, and
that the five cap gates (`plan_revise_cap`, `planner_escalation_cap`, `coder_clarify_cap`,
`coder_fix_cap`, `testwriter_cap`) still fall back to their generic question unchanged on resume.
