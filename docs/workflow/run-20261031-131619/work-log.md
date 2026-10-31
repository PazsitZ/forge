# Run 20261031-131619 — Forge v2 Phase 5 (manual, with one real host run)

**Not a `/forge` run, but this time there was a run.** P0–P4 were hand-edited because each phase
edited the code that decides what the previous phase's decisions mean. P5 is the same in that respect
— it changes agent specs and validators — and different in one: the acceptance evidence is an actual
pipeline executing on a second host. `examples/workflow/run-20261031-125958/` is that run. It was
started **before** the defects it found were fixed, which is the only reason it found them.

- Branch: `forge-v2/p5-hosts-hygiene` (P4 HEAD `734a363`), P5 work on top
- Phase detail: `docs/todo/phases/phase-5-hosts-hygiene.md` — 9 criteria, 9 landed
- Changelog: `docs/changelog/20261031-forge-driver-v2-p5-hosts-hygiene.md`
- Example run: `examples/workflow/run-20261031-125958/` (host `pi`, `--policy auto`, design-doc input)
- Tracker: `docs/todo/forge-driver-v2-tracker.md` — P5 section

## What was built

`scripts/prompts/executors/claude.md`, `pi.md` (new) — host mechanics per host: verbs, action shapes,
the dispatch call each host really has, how a skill is reached, how an answer returns. Quoted heredoc on
stdin is primary in both, because it is the only transport that carries `$`, backticks and newlines
unchanged. `p5_executor_parity` reads both files against `contract.mjs` rather than trusting the prose.

`commands/forge.md` (rewritten) — a thin loader plus a no-template-host appendix with one row per
`doctor` check.

`contract.mjs` — `CALLABLE_VERBS` single-sources the CLI surface; `REVIEW` gains `STATUS`, `ISSUES`,
`NOTES`, the structure the reviewer already declared.

`agents/*.md` — `dispatcher` → `driver` in four specs; host-neutral skill wording. And the fix the live
run forced: the planner's handoff example omitted `agent` and `ts`, both required by
`COMMON_HANDOFF_REQUIRED`, so a planner obeying its own spec had its handoff rejected. Phase-0 parity now
diffs payload keys against the contract, and `handoff.mjs` reads a spec value of `… | null` as nullable.

`validators.mjs` — **D2**. `validateReview` counted every `file:line` bullet as a finding, so a clean
review's `**notes for test-writer**` produced "3 finding(s) open" and bounced test work onto the coder,
who cannot legally touch `tests/` and answered `files_touched: []`. Findings now come from declared
structure: per-file `status:`, bullets under `**issues**`; the loose scan stays only as a fail-toward-
safety fallback when `overall` says `issues-found` and nothing was declared. `stripMd` stopped eating
underscores.

`policy-auto.mjs` + `machine.mjs` — **D1**. An unanswerable gate aborts, but the abort was implemented by
returning a label and falling through the option check, so the reason contradicted itself: answered
"with `Abort`, which is not one of its options" *and* "has no rule for gate". A resolution now carries an
explicit `abort` flag; the reason is one sentence naming stage, artifact, defects, real options, and that
the run directory is intact.

Hygiene — `.gitignore` narrowed to four entries; `assets/pipeline.py` tracked and both SVGs regenerate
byte-identical; `docs/pi-agentic-pipeline-guide.md` tracked and rewritten (its headline claim was false
against this branch); `bootstrap.md`'s install layout gained `agents/`, `commands/`, `skills/` and a copy
step; README gained pi install, the four verbs, the stdin answer, the true layout, and links.

Tests — `phase-5.test.mjs` (9, all ACs), `p4_clean_review_notes_are_not_findings` using the live review
verbatim, `p4_auto_no_guessing` tightened to one coherent statement, phase-0 word-sweep exception pinned
to the four approved files, `fake-host` `runScenario(..., {cwd})` so AC-P5-6 runs inside this repo.

## What the live run taught

Seven driver calls: planner → validator send-back → planner → coder → qa-reviewer → test-writer →
docs-writer → `done`. Three auto gate decisions on `events.jsonl`. In the toy project: 4 → 12 tests,
all passing; changelog written; design doc marked `final`.

1. **A spec example must satisfy its own contract.** The rejected planner handoff was not a pi problem
   and not a parser problem. 155 harness tests could not see it, because every fixture is written by the
   author of the code under test.
2. **A clean review is not a bag of line references.** Structured output must be read as structure.
3. **An abstention must not be dressed up as an answer.** "The machine did not know" and "the machine
   answered wrongly" call for different human responses.
4. **Weak models degrade quietly and the pipeline notices.** The `researcher` subagent returned tool-call
   echoes; the docs-writer recorded that in `docs-updates.md` and verified by reading the tree. The
   fallback worked; reading the logs of a run you did not watch is still required.
5. **Ignored documents are unverified documents.** The guide that was wrong for two phases was wrong
   partly because nothing read it in CI, and the diagram had no tracked generator at all.

## Open — D3

Findings that name only test files route to the coder, which is barred from `tests/`. P5 changed what a
finding *is*; it did not change who receives one. Needs routing on the file class in the findings, plus a
ruling on whether a plan may authorise a coder to add a test. Written into the changelog's *Known defect*
section rather than half-fixed here.

## Verification

| check | result |
|---|---|
| `node --test tests/scripts/acceptance/phase-5.test.mjs` | 9 / 9 |
| `node --test tests/scripts/*.test.mjs tests/scripts/acceptance/*.test.mjs` | 156 pass, 0 fail, 0 skipped |
| `python3 assets/pipeline.py` | SVGs byte-identical, no dispatcher node |
| `node scripts/forge-driver.mjs doctor` | `status: ok`, exit 0 |
| live pi run | `done`; 3 auto gate records; toy suite 12/12 |
| AC-P5-6 | harness run inside this repo leaves `git status --porcelain docs/` empty |
